/**
 * Survivor-group ownership after SIGSTOP (PRD §5.3, C-LIFE-10). A group ID from an
 * earlier table is never enough for SIGKILL: retain its pre-signal member identities,
 * then require a fresh read to confirm a live, stopped anchor in that same group.
 */
import { errnoCode } from "../../../core/errors.ts";
import { type ProcessEntry, processIdentity } from "../process-table.ts";
import type { DescendantRecord } from "./record.ts";
import type { SweepOps, SweepState } from "./rounds.ts";

export class SurvivorAnchors {
  private readonly members = new Map<number, ReadonlyMap<string, ProcessEntry>>();
  private readonly readAfterStop = new Set<number>();
  private readonly groupsWithStoppedOriginalAnchor = new Set<number>();
  private readonly rejectedGroups = new Set<number>();
  private readonly exceptionMembers = new Map<number, ReadonlySet<string>>();

  private readonly state: SweepState;
  private readonly record: DescendantRecord;
  private readonly ops: SweepOps;
  private byGroup = new Map<number, Map<string, ProcessEntry>>();

  constructor(state: SweepState, record: DescendantRecord, ops: SweepOps) {
    this.state = state;
    this.record = record;
    this.ops = ops;
  }

  /** Wraps SIGSTOP so its first successful send retains that table's member identities. */
  stoppingOps(): SweepOps {
    return {
      ...this.ops,
      stopGroup: (group) => {
        const members = new Map(this.byGroup.get(group));
        this.ops.stopGroup(group);
        if (!this.members.has(group)) this.members.set(group, members);
      },
    };
  }

  /** Reject unowned holds; restore only a freshly identified original member’s group. */
  afterRead(
    table: readonly ProcessEntry[],
    discovered: ReadonlyMap<number, ReadonlySet<ProcessEntry>>,
  ): {
    readonly unsafe: ReadonlySet<number>;
    readonly heldWithAmbiguousChildren: ReadonlySet<number>;
  } {
    this.byGroup = new Map();
    for (const row of table) {
      if (row.zombie) continue;
      const members = this.byGroup.get(row.pgid) ?? new Map<string, ProcessEntry>();
      members.set(processIdentity(row), row);
      this.byGroup.set(row.pgid, members);
    }
    const parentsByGroup = new Map<number, ReadonlySet<number>>();
    const heldWithAmbiguousChildren = new Set<number>();
    const unsafe = this.record.unsafeSurvivorGroups(table, (child) => {
      const beforeStop = this.members.get(child.pgid);
      if (beforeStop === undefined || beforeStop.has(processIdentity(child))) return false;
      let parents = parentsByGroup.get(child.pgid);
      if (parents === undefined) {
        parents = this.stoppedParents(child.pgid, beforeStop);
        parentsByGroup.set(child.pgid, parents);
      }
      if (!parents.has(child.ppid)) return false;
      heldWithAmbiguousChildren.add(child.pgid);
      return true;
    });
    for (const [group, identities] of this.members) {
      this.readAfterStop.add(group);
      const current = this.byGroup.get(group) ?? new Map<string, ProcessEntry>();
      const anchors = [...current.values()].filter((row) => identities.has(processIdentity(row)));
      const originalScope = this.exceptionMembers.get(group);
      if (
        anchors.length === 0 ||
        unsafe.has(group) ||
        (originalScope !== undefined &&
          !this.scopeStayedHeld(current, originalScope, table, discovered))
      ) {
        this.restore(group);
      } else {
        if (heldWithAmbiguousChildren.has(group) && originalScope === undefined)
          this.exceptionMembers.set(group, new Set(current.keys()));
        if (anchors.some((row) => row.stopped)) this.groupsWithStoppedOriginalAnchor.add(group);
        else this.groupsWithStoppedOriginalAnchor.delete(group);
      }
    }
    return { unsafe, heldWithAmbiguousChildren: new Set(this.exceptionMembers.keys()) };
  }

  /** A hold dependent on ambiguity cannot expand or supply new stop authority on later reads. */
  private scopeStayedHeld(
    current: ReadonlyMap<string, ProcessEntry>,
    originalScope: ReadonlySet<string>,
    table: readonly ProcessEntry[],
    discovered: ReadonlyMap<number, ReadonlySet<ProcessEntry>>,
  ): boolean {
    const pids = new Set<number>();
    for (const [identity, row] of current) {
      if (!(originalScope.has(identity) && row.stopped)) return false;
      pids.add(row.pid);
    }
    // Strict discovery can exclude this group after an ambiguous child is recorded.
    // A previously unseen detached descendant cannot silently disappear from cleanup.
    return !table.some(
      (row) =>
        !(row.zombie || row.shared) &&
        pids.has(row.ppid) &&
        !current.has(processIdentity(row)) &&
        !discovered.has(row.pgid),
    );
  }

  /** A new child may share an existing hold only through a verified pre-stop parent. */
  private stoppedParents(
    group: number,
    beforeStop: ReadonlyMap<string, ProcessEntry>,
  ): ReadonlySet<number> {
    // unsafeSurvivorGroups calls us only for live rows already indexed in this read.
    const rows = [...this.byGroup.get(group)!.values()];
    const originals = rows.filter(
      (row) => !row.shared && beforeStop.get(processIdentity(row))?.shared === false,
    );
    return rows.some((row) => !row.stopped)
      ? new Set()
      : new Set(this.record.restorableMembers(originals).map((row) => row.pid));
  }

  /** A failed read or deadline cannot turn an unconfirmed SIGSTOP into authority to kill. */
  restoreUnconfirmed(): void {
    for (const group of this.members.keys()) {
      if (!this.groupsWithStoppedOriginalAnchor.has(group) || this.state.unheld.includes(group))
        this.restore(group);
    }
  }

  get rejected(): ReadonlySet<number> {
    return this.rejectedGroups;
  }

  private restore(group: number): void {
    this.state.failures.record(
      "a survivor group could not be safely confirmed stopped",
      undefined,
      [group],
    );
    this.rejectedGroups.add(group);
    const identities = this.members.get(group)!;
    this.members.delete(group);
    this.state.signaledGroupIds.delete(group);
    const index = this.state.signaledDescendantGroupIds.indexOf(group);
    this.state.signaledDescendantGroupIds.splice(index, 1);
    if (!this.readAfterStop.has(group)) {
      this.record.markUnknownResume();
      this.record.resumes.remember([...identities.values()], group);
      return;
    }
    const original = [...(this.byGroup.get(group)?.values() ?? [])].filter((row) =>
      identities.has(processIdentity(row)),
    );
    if (original.length === 0) {
      // A raced STOP may hold unmatched members; without an original identity CONT is unsafe.
      // Later empty scans cannot erase that unresolved restoration.
      if (this.byGroup.has(group)) this.record.markUnknownResume();
      return;
    }
    try {
      this.ops.continueGroup(group);
    } catch (error) {
      if (errnoCode(error) === "ESRCH") return;
      this.record.resumes.remember(original, group);
      this.state.failures.record("could not resume an unconfirmed survivor group", error, [group]);
    }
  }
}

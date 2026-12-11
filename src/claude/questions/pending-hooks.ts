/** Keep caller decisions held until their exact settlement, proven turn ending, or session exit (§5.10). */
import type { Candidate } from "./candidate.ts";
import { QuestionHookBudget, questionHookEntryLimit } from "./hook-budget.ts";
import type { QuestionHookOwner } from "./turn-end.ts";

const pendingReferenceBytes = 32;
type OverflowGroup = {
  readonly owner: QuestionHookOwner;
  count: number;
  sealed: boolean;
};
type Invocation = { generation: number; settled: boolean; group: OverflowGroup | undefined };
type Binding = {
  readonly targets: readonly WeakRef<Candidate>[];
  readonly commonOwner: QuestionHookOwner | undefined;
  readonly bytes: number;
};

function sameOwner(a: QuestionHookOwner, b: QuestionHookOwner): boolean {
  return (
    a.promptId === b.promptId && a.isSubmissionGenerationCurrent === b.isSubmissionGenerationCurrent
  );
}

export class PendingQuestionHooks {
  private readonly bindings = new Map<Invocation, Binding>();
  private readonly budget = new QuestionHookBudget();
  private readonly groups = new Set<OverflowGroup>();
  private generation = 0;
  count = 0;

  begin(owner: QuestionHookOwner): Invocation {
    const group = this.groupFor(owner);
    if (group) group.count++;
    this.count++;
    return { generation: this.generation, settled: false, group };
  }
  private groupFor(owner: QuestionHookOwner): OverflowGroup | undefined {
    // Beyond the bounded owner index, only this invocation's caller can settle it until SessionEnd.
    for (const group of this.groups)
      if (!group.sealed && sameOwner(group.owner, owner)) return group;
    if (this.groups.size >= questionHookEntryLimit) return undefined;
    const group = { owner, count: 0, sealed: false };
    this.groups.add(group);
    return group;
  }
  active(call: Invocation): boolean {
    return (
      !call.settled &&
      call.generation === this.generation &&
      (!call.group || this.groups.has(call.group))
    );
  }
  bind(call: Invocation, candidates: readonly Candidate[], owner: QuestionHookOwner): boolean {
    const first = candidates[0] ?? owner;
    const commonOwner = candidates.every((c) => sameOwner(c, first))
      ? {
          promptId: first.promptId,
          isSubmissionGenerationCurrent: first.isSubmissionGenerationCurrent,
        }
      : undefined;
    const bytes =
      candidates.length * pendingReferenceBytes + 2 * (commonOwner?.promptId?.length ?? 0);
    if (!this.budget.reserve(bytes)) return false;
    this.leaveGroup(call);
    this.bindings.set(call, { targets: candidates.map((c) => new WeakRef(c)), commonOwner, bytes });
    return true;
  }
  private leaveGroup(call: Invocation): void {
    const group = call.group;
    call.group = undefined;
    if (group && --group.count === 0) this.groups.delete(group);
  }
  settle(call: Invocation): readonly WeakRef<Candidate>[] | undefined {
    call.settled = true;
    this.count--;
    this.leaveGroup(call);
    const binding = this.bindings.get(call);
    if (binding) {
      this.bindings.delete(call);
      this.budget.release(binding.bytes);
    }
    return binding?.targets;
  }
  capture(
    owns: (candidate: Candidate) => boolean,
    ownsHookOwner: (owner: QuestionHookOwner) => boolean,
  ) {
    const calls = [...this.bindings].filter(
      ([, { targets, commonOwner }]) =>
        (targets.length > 0 &&
          targets.every((target) => {
            const candidate = target.deref();
            return candidate !== undefined && owns(candidate);
          })) ||
        (commonOwner !== undefined && ownsHookOwner(commonOwner)),
    );
    const groups = [...this.groups].filter((group) => ownsHookOwner(group.owner));
    // New calls from the same named turn must not join a captured counter while callbacks run.
    for (const group of groups) group.sealed = true;
    return {
      coversAll: () =>
        this.count ===
        calls.filter(([call]) => this.active(call)).length +
          groups.reduce((sum, group) => sum + (this.groups.has(group) ? group.count : 0), 0),
      finish: (release: (targets: readonly WeakRef<Candidate>[]) => void) => {
        for (const group of groups) {
          if (this.groups.delete(group)) this.count -= group.count;
        }
        for (const [call, binding] of calls) {
          if (!this.active(call)) continue;
          this.settle(call);
          release(binding.targets);
        }
      },
    };
  }
  clear(): void {
    this.generation++;
    this.count = 0;
    this.bindings.clear();
    this.groups.clear();
    this.budget.clear();
  }
}

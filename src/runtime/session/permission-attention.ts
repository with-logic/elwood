/** Share a native approval and its rendered menu as one attention episode (PRD §5.3). */
import {
  observeAttention,
  type RenderedObservers,
  withBlockingRules,
} from "../../core/rendered-observers.ts";
import { emptyScreen, type ScreenFactReading } from "../../core/screen-facts.ts";
import { TurnStateWatcher } from "../../core/turn-state.ts";
import { captureNativePaintGeneration } from "../../terminal/cursor.ts";
import type { SessionLifecycle } from "./lifecycle.ts";

type SessionState = "closing" | "inputBlocking" | "status" | "terminal" | "permissionAttention";
type Session = Pick<SessionLifecycle, SessionState | "submitEvidence" | "stopCompletion">;
export type SessionPermissionGate = Pick<PermissionAttention, "holdsInput" | "observeScreen">;
/** A request remains private during caller arbitration. Only undecided requests publish attention. */
type Request<Group> = {
  requestedAtMs: number;
  attentionPublished: boolean;
  preTool: boolean;
  group: Group | undefined;
};
type TurnEnd =
  | [source: "hook", idle: boolean]
  | [source: "transcript", idle: true, ending: "rollout_turn_ended"];
export class PermissionAttention<Group = never> {
  private readonly requestsByInvocation = new Map<string | undefined, Set<Request<Group>>>();
  private publishedCount = 0;
  private unkeyedHold: { group: Group | undefined } | undefined;
  private unpublishedPreToolRequestCount = 0;
  private readonly session: Session;
  private readonly observers: RenderedObservers;
  private readonly label: string | undefined;
  private screen = emptyScreen;
  private readonly permissionTurn = new TurnStateWatcher();
  private minimumEndTimeMs: number | undefined;
  private nativePaint!: () => number | undefined;
  private ownsClearance: (() => boolean) | undefined;

  constructor(session: Session, observers: RenderedObservers, label?: string) {
    this.session = session;
    this.observers = observers;
    this.label = label;
  }
  get holdsInput(): boolean {
    return this.publishedCount > 0 || this.requestsByInvocation.size !== 0;
  }
  /** One entry per live hold or pending decision. Mixed unkeyed holds have no single group. */
  *groups() {
    if (this.unkeyedHold) yield this.unkeyedHold.group;
    for (const bucket of this.requestsByInvocation.values())
      for (const request of bucket) yield request.group;
  }
  begin(
    invocationKey: string | undefined,
    options?: { preTool: true; ownsInvocation?: () => boolean; group?: Group },
  ) {
    const { group, ownsInvocation } = options ?? {};
    const preTool = options?.preTool === true;
    const request = { requestedAtMs: Date.now(), attentionPublished: false, preTool, group };
    if (preTool) this.unpublishedPreToolRequestCount++;
    const bucket = this.requestsByInvocation.get(invocationKey) ?? new Set<Request<Group>>();
    bucket.add(request);
    this.requestsByInvocation.set(invocationKey, bucket);
    this.ownsClearance = ownsInvocation ?? this.session.stopCompletion.captureCallerWriteFence();
    this.permissionTurn.arm();
    this.nativePaint = captureNativePaintGeneration(this.session.terminal);
    this.permissionTurn.submitted(
      () => this.nativePaint() !== undefined,
      this.screen === emptyScreen || this.screen.facts.interrupt_complete_visible,
    );
    return (requiresHuman: boolean) => {
      const pending = this.requestsByInvocation.get(invocationKey);
      if (!pending?.has(request) || request.attentionPublished || ownsInvocation?.() === false)
        return;
      if (!requiresHuman || this.session.closing.signal.aborted) {
        this.remove(invocationKey, pending, request);
        return;
      }
      this.recordMinimumEndTime(invocationKey, request);
      // One settled hold covers unkeyed requests. Mixed groups lose turn ownership.
      if (invocationKey === undefined) {
        this.remove(invocationKey, pending, request);
        if (!this.unkeyedHold) {
          this.publishedCount++;
          this.unkeyedHold = { group: request.group };
        } else if (this.unkeyedHold.group !== request.group) this.unkeyedHold.group = undefined;
      } else {
        if (request.preTool) this.unpublishedPreToolRequestCount--;
        request.attentionPublished = true;
        this.publishedCount++;
      }
      if (!this.label) return; // Unattributed requests hold writes without publishing turn status.
      this.session.inputBlocking = true;
      observeAttention(
        this.observers,
        withBlockingRules(this.screen, [this.label]),
        this.session,
        "hook",
      );
    };
  }
  // A private tracker can span turns. Completed grouped keys cannot constrain other turns.
  private recordMinimumEndTime(key: string | undefined, request: Request<Group>) {
    const at = request.requestedAtMs;
    if (this.label || request.group === undefined || key === undefined)
      this.minimumEndTimeMs = Math.max(this.minimumEndTimeMs ?? at, at);
  }
  private remove(key: string | undefined, bucket: Set<Request<Group>>, request: Request<Group>) {
    bucket.delete(request);
    if (!bucket.size) this.requestsByInvocation.delete(key);
    if (request.attentionPublished) this.publishedCount--;
    else if (request.preTool) this.unpublishedPreToolRequestCount--;
  }
  complete(
    invocationKey: string | undefined,
    source: "hook" | "transcript",
    evidenceTimeMs: number,
    acceptsGroup?: (group: Group | undefined) => boolean,
  ): void {
    if (!invocationKey || (source === "transcript" && !this.ownsClearance?.())) return;
    // A reused key is ambiguous, and a transcript record can predate the current request.
    const bucket = this.requestsByInvocation.get(invocationKey);
    if (bucket?.size !== 1) return;
    const request = bucket.values().next().value!;
    if (evidenceTimeMs < request.requestedAtMs || acceptsGroup?.(request.group) === false) return;
    this.remove(invocationKey, bucket, request);
    if (request.attentionPublished) this.clear(source, false);
  }
  get tracksTurnEnd(): boolean {
    return this.minimumEndTimeMs !== undefined || this.holdsInput;
  }
  acceptsEndingAt(evidenceTimeMs: number): boolean {
    const latest = this.minimumEndTimeMs ?? Number.NEGATIVE_INFINITY;
    if (!(this.ownsClearance?.() && evidenceTimeMs >= latest)) return false;
    for (const bucket of this.requestsByInvocation.values())
      for (const request of bucket) if (evidenceTimeMs < request.requestedAtMs) return false;
    return true;
  }
  /** Callers must verify ownership of every live group before ending all holds. */
  end(...[source, idle, ending]: TurnEnd): void {
    const hadTurnWideMinimum = this.minimumEndTimeMs !== undefined;
    const stillPublished = this.publishedCount > 0;
    this.discard();
    if (stillPublished) this.clear(source, idle);
    else if (
      hadTurnWideMinimum &&
      ending &&
      this.session.status === "running" &&
      !this.screen.facts.blocking_prompt_visible
    ) {
      // Escape can commit the command completion and turn_aborted in a single scan.
      // A second Codex tracker can still hold input. The pending rollout retries after release.
      if (!this.session.permissionAttention?.holdsInput) this.session.submitEvidence(ending);
    }
  }
  /** Retire receipts without publishing clearance for a different submission. */
  discard() {
    this.ownsClearance = undefined;
    this.minimumEndTimeMs = undefined;
    this.requestsByInvocation.clear();
    this.publishedCount = 0;
    this.unkeyedHold = undefined;
    this.unpublishedPreToolRequestCount = 0;
  }
  private clear(source: "hook" | "transcript", idle: boolean) {
    if (
      !this.label ||
      this.publishedCount > 0 ||
      this.screen.facts.blocking_prompt_visible ||
      this.session.closing.signal.aborted
    )
      return;
    this.session.inputBlocking = false;
    const facts = { ...emptyScreen.facts, working_visible: !idle, composer_visible: idle };
    observeAttention(this.observers, { facts, matched: [] }, this.session, source);
  }
  observeScreen(reading: ScreenFactReading, idleComposer: () => boolean): ScreenFactReading {
    const { facts } = reading;
    if (facts.blocking_prompt_visible || facts.composer_visible || facts.working_visible)
      this.screen = reading;
    if (!(this.publishedCount || this.unpublishedPreToolRequestCount)) return reading;
    // Require fresh working-to-idle evidence or a fresh interrupt to retire this generation.
    const edge =
      this.nativePaint() === undefined
        ? undefined
        : this.permissionTurn.observe({
            ...facts,
            // While a private pre-tool call is pending, only fresh interrupt evidence can clear it.
            working_visible: !this.unpublishedPreToolRequestCount && facts.working_visible,
            composer_visible:
              !this.unpublishedPreToolRequestCount && facts.composer_visible && idleComposer(),
          });
    if (!facts.blocking_prompt_visible && edge === "ended" && this.ownsClearance?.()) {
      this.discard();
      return reading;
    }
    return this.publishedCount && this.label ? withBlockingRules(reading, [this.label]) : reading;
  }
}

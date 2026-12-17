/** Share a native approval and its rendered menu as one attention episode (PRD §5.3). */
import {
  observeAttention,
  type RenderedObservers,
  withBlockingRules,
} from "../../core/rendered-observers.ts";
import type { ScreenFactReading } from "../../core/screen-facts.ts";
import { TurnStateWatcher } from "../../core/turn-state.ts";
import { captureNativePaintGeneration } from "../../terminal/cursor.ts";
import type { SessionLifecycle } from "./lifecycle.ts";

type Session = Pick<
  SessionLifecycle,
  "closing" | "inputBlocking" | "submitEvidence" | "status" | "terminal" | "stopCompletion"
>;
const emptyScreen: ScreenFactReading = {
  matched: [],
  facts: {
    blocking_prompt_visible: false,
    working_visible: false,
    composer_visible: false,
    interrupt_complete_visible: false,
    resume_loading_visible: false,
  },
};
export type SessionPermissionGate = Pick<PermissionAttention, "holdsInput" | "observeScreen">;
/** A request remains private during caller arbitration. Only undecided requests publish attention. */
type Request = { requestedAtMs: number; attentionPublished: boolean; preTool: boolean };
type TurnEnd =
  | [source: "hook", idle: boolean]
  | [source: "transcript", idle: true, ending: "rollout_turn_ended"];
export class PermissionAttention {
  private readonly requestsByInvocation = new Map<string | undefined, Set<Request>>();
  private publishedCount = 0;
  private unkeyedPublished = false; // One settled hold per turn for requests without keys.
  private unpublishedPreToolRequestCount = 0;
  private readonly session: Session;
  private readonly observers: RenderedObservers;
  private readonly label: string | undefined;
  private screen = emptyScreen;
  private readonly permissionTurn = new TurnStateWatcher();
  private latestPublishedRequestAtMs: number | undefined;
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

  begin(
    invocationKey: string | undefined,
    options?: { preTool: true; ownsInvocation?: () => boolean },
  ) {
    const ownsInvocation = options?.ownsInvocation;
    const preTool = options?.preTool === true;
    const request = { requestedAtMs: Date.now(), attentionPublished: false, preTool };
    if (preTool) this.unpublishedPreToolRequestCount++;
    const bucket = this.requestsByInvocation.get(invocationKey) ?? new Set<Request>();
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
      this.latestPublishedRequestAtMs = Math.max(
        this.latestPublishedRequestAtMs ?? request.requestedAtMs,
        request.requestedAtMs,
      );
      if (invocationKey === undefined) {
        this.remove(invocationKey, pending, request);
        if (!this.unkeyedPublished) this.publishedCount++;
        this.unkeyedPublished = true;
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
  private remove(invocationKey: string | undefined, bucket: Set<Request>, request: Request) {
    bucket.delete(request);
    if (!bucket.size) this.requestsByInvocation.delete(invocationKey);
    if (request.attentionPublished) this.publishedCount--;
    else if (request.preTool) this.unpublishedPreToolRequestCount--;
  }

  complete(
    invocationKey: string | undefined,
    source: "hook" | "transcript",
    evidenceTimeMs: number,
  ): void {
    if (!invocationKey || (source === "transcript" && !this.ownsClearance?.())) return;
    // A reused key is ambiguous, and a transcript record can predate the current request.
    const bucket = this.requestsByInvocation.get(invocationKey);
    if (bucket?.size !== 1) return;
    const request = bucket.values().next().value!;
    if (evidenceTimeMs < request.requestedAtMs) return;
    this.remove(invocationKey, bucket, request);
    if (request.attentionPublished) this.clear(source, false);
  }
  get tracksTurnEnd(): boolean {
    return this.latestPublishedRequestAtMs !== undefined || this.holdsInput;
  }
  acceptsEndingAt(evidenceTimeMs: number): boolean {
    if (
      !(
        this.ownsClearance?.() &&
        evidenceTimeMs >= (this.latestPublishedRequestAtMs ?? Number.NEGATIVE_INFINITY)
      )
    )
      return false;
    for (const bucket of this.requestsByInvocation.values())
      for (const request of bucket) if (evidenceTimeMs < request.requestedAtMs) return false;
    return true;
  }

  /** Retire the owning turn. Verified transcript endings can also clear after tool completion. */
  end(...[source, idle, ending]: TurnEnd): void {
    const hadPublishedAttention = this.latestPublishedRequestAtMs !== undefined;
    const stillPublished = this.publishedCount > 0;
    this.discard();
    if (stillPublished) this.clear(source, idle);
    else if (
      hadPublishedAttention &&
      ending &&
      this.session.status === "running" &&
      !this.screen.facts.blocking_prompt_visible
    ) {
      // Escape can commit the command completion and turn_aborted in a single scan.
      this.session.submitEvidence(ending);
    }
  }
  /** Retire receipts without publishing clearance for a different submission. */
  discard() {
    this.ownsClearance = undefined;
    this.latestPublishedRequestAtMs = undefined;
    this.requestsByInvocation.clear();
    this.publishedCount = 0;
    this.unkeyedPublished = false;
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

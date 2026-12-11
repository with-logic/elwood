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

/** A request remains private during caller arbitration. Only undecided requests publish attention. */
type Request = { requestedAtMs: number; attentionPublished: boolean; preTool: boolean };
type TurnEnd =
  | [source: "hook", idle: boolean]
  | [source: "transcript", idle: true, ending: "rollout_turn_ended"];
export class PermissionAttention {
  private readonly requestsByInvocation = new Map<string | undefined, Set<Request>>();
  private publishedCount = 0;
  private privatePreTools = 0;
  private readonly session: Session;
  private readonly observers: RenderedObservers;
  private readonly label: string;
  private screen = emptyScreen;
  private readonly turn = new TurnStateWatcher();
  private latestPublishedRequestAtMs: number | undefined;
  // begin records the paint fence before any request can be observed.
  private nativePaint!: () => number | undefined;
  private ownsGeneration: (() => boolean) | undefined;

  constructor(session: Session, observers: RenderedObservers, label: string) {
    this.session = session;
    this.observers = observers;
    this.label = label;
  }

  get holdsInput(): boolean {
    return this.requestsByInvocation.size !== 0;
  }

  /** Hold input now. After hook arbitration, pass true if the human still needs to decide. */
  begin(invocationKey: string | undefined, options?: { preTool: true }) {
    const preTool = options?.preTool === true;
    const request = { requestedAtMs: Date.now(), attentionPublished: false, preTool };
    if (preTool) this.privatePreTools++;
    const bucket = this.requestsByInvocation.get(invocationKey) ?? new Set<Request>();
    bucket.add(request);
    this.requestsByInvocation.set(invocationKey, bucket);
    this.ownsGeneration = this.session.stopCompletion.captureSubmissionGeneration();
    this.turn.arm();
    this.nativePaint = captureNativePaintGeneration(this.session.terminal);
    this.turn.submitted(
      () => this.nativePaint() !== undefined,
      this.screen === emptyScreen || this.screen.facts.interrupt_complete_visible,
    );
    return (requiresHuman: boolean) => {
      const pending = this.requestsByInvocation.get(invocationKey);
      if (!pending?.has(request) || request.attentionPublished) return;
      if (!requiresHuman || this.session.closing.signal.aborted) {
        this.remove(invocationKey, pending, request);
        return;
      }
      this.latestPublishedRequestAtMs = Math.max(
        this.latestPublishedRequestAtMs ?? request.requestedAtMs,
        request.requestedAtMs,
      );
      if (request.preTool) this.privatePreTools--;
      request.attentionPublished = true;
      this.publishedCount++;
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
    else if (request.preTool) this.privatePreTools--;
  }

  complete(
    invocationKey: string | undefined,
    source: "hook" | "transcript",
    evidenceTimeMs: number,
  ): void {
    if (!invocationKey) return;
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
        this.ownsGeneration?.() &&
        evidenceTimeMs >= (this.latestPublishedRequestAtMs ?? Number.NEGATIVE_INFINITY)
      )
    )
      return false;
    for (const bucket of this.requestsByInvocation.values())
      for (const request of bucket) if (evidenceTimeMs < request.requestedAtMs) return false;
    return true;
  }

  end(...[source, idle, ending]: TurnEnd): void {
    const owned = this.latestPublishedRequestAtMs !== undefined;
    const published = this.publishedCount > 0;
    this.reset();
    if (published) this.clear(source, idle);
    else if (
      owned &&
      ending &&
      this.session.status === "running" &&
      !this.screen.facts.blocking_prompt_visible
    ) {
      // Escape can commit the command completion and turn_aborted in a single scan.
      this.session.submitEvidence(ending);
    }
  }

  private reset() {
    this.latestPublishedRequestAtMs = undefined;
    this.requestsByInvocation.clear();
    this.publishedCount = 0;
    this.privatePreTools = 0;
  }
  private clear(source: "hook" | "transcript", idle: boolean) {
    if (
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
    if (!(this.publishedCount || this.privatePreTools)) return reading;
    // Only fresh work followed by the actual idle composer, or a new interrupt banner, can
    // end this generation. Removing matching permission text from a repaint is insufficient.
    const edge =
      this.nativePaint() === undefined
        ? undefined
        : this.turn.observe({
            ...facts,
            // A private pre-tool call can precede an unrecognized menu with a composer.
            // A fresh interrupt banner can clear it even while the old working footer remains.
            working_visible: !this.privatePreTools && facts.working_visible,
            composer_visible: !this.privatePreTools && facts.composer_visible && idleComposer(),
          });
    if (!facts.blocking_prompt_visible && edge === "ended" && this.ownsGeneration?.()) {
      this.reset();
      return reading;
    }
    return this.publishedCount ? withBlockingRules(reading, [this.label]) : reading;
  }
}

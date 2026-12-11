/** Share a native approval and its rendered menu as one attention episode (PRD §5.3). */
import {
  observeAttention,
  type RenderedObservers,
  withBlockingRules,
} from "../../core/rendered-observers.ts";
import type { ScreenFactReading } from "../../core/screen-facts.ts";
import { TurnStateWatcher } from "../../core/turn-state.ts";
import { captureRenderProgress } from "../../terminal/cursor.ts";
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
type Request = { toolUseId: string | undefined; since: number; shown: boolean };
export class PermissionAttention {
  private readonly requests = new Set<Request>();
  private readonly session: Session;
  private readonly observers: RenderedObservers;
  private readonly label: string;
  private screen = emptyScreen;
  private readonly turn = new TurnStateWatcher();
  private publishedSince: number | undefined;
  private ownsGeneration: (() => boolean) | undefined;

  constructor(session: Session, observers: RenderedObservers, label: string) {
    this.session = session;
    this.observers = observers;
    this.label = label;
  }

  get holdsInput(): boolean {
    return this.requests.size !== 0;
  }

  begin(toolUseId: string | undefined) {
    const request = { toolUseId, since: Date.now(), shown: false };
    this.requests.add(request);
    this.ownsGeneration = this.session.stopCompletion.captureSubmissionGeneration();
    this.turn.arm();
    this.turn.submitted(
      captureRenderProgress(this.session.terminal),
      this.screen === emptyScreen || this.screen.facts.interrupt_complete_visible,
    );
    return (requiresHuman: boolean) => {
      if (!this.requests.has(request)) return;
      if (!requiresHuman || this.session.closing.signal.aborted) {
        this.requests.delete(request);
        return;
      }
      this.publishedSince = Math.max(this.publishedSince ?? request.since, request.since);
      request.shown = true;
      this.session.inputBlocking = true;
      observeAttention(
        this.observers,
        withBlockingRules(this.screen, [this.label]),
        this.session,
        "hook",
      );
    };
  }

  complete(toolUseId: unknown, source: "hook" | "transcript", time: number): void {
    if (typeof toolUseId !== "string" || !toolUseId) return;
    const matches = [...this.requests].filter((request) => request.toolUseId === toolUseId);
    if (matches.length !== 1 || time < matches[0]!.since) return;
    const request = matches[0]!;
    this.requests.delete(request);
    if (request.shown) this.clear(source, false);
  }

  get tracksTurnEnd(): boolean {
    return this.publishedSince !== undefined || this.holdsInput;
  }
  acceptsEndingAt(time: number): boolean {
    return (
      this.ownsGeneration?.() === true &&
      time >= (this.publishedSince ?? Number.NEGATIVE_INFINITY) &&
      [...this.requests].every((request) => time >= request.since)
    );
  }

  end(source: "hook" | "transcript", idle: boolean, ending?: "rollout_turn_ended"): void {
    const owned = this.publishedSince !== undefined;
    this.publishedSince = undefined;
    const published = this.shown();
    this.requests.clear();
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

  private shown(): boolean {
    for (const request of this.requests) if (request.shown) return true;
    return false;
  }
  private clear(source: "hook" | "transcript", idle: boolean) {
    if (
      this.shown() ||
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
    if (!this.shown()) return reading;
    // Only fresh work followed by the actual idle composer, or a new interrupt banner, can
    // end this generation. Removing matching permission text from a repaint is insufficient.
    const edge = this.turn.observe({
      ...facts,
      composer_visible: facts.composer_visible && idleComposer(),
    });
    if (!facts.blocking_prompt_visible && edge === "ended" && this.ownsGeneration?.()) {
      this.requests.clear();
      this.publishedSince = undefined;
      return reading;
    }
    return withBlockingRules(reading, [this.label]);
  }
}

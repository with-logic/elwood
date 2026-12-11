/** Bind public question discovery, guarded answers and shutdown (PRD §5.10). */
import { subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { ElwoodActivityEvent, ElwoodAgentKind } from "../activity/index.ts";
import type { Unsubscribe } from "../types.ts";
import type { QuestionAdapter } from "./adapter.ts";
import { readQuestionFrame } from "./input.ts";
import { QuestionObserverFailure } from "./notification-errors.ts";
import { observeQuestionNotifications, type QuestionObservationEmitter } from "./observers.ts";
import { QuestionRegistry } from "./registry.ts";
import { QuestionTransaction } from "./transaction.ts";
import type { ElwoodQuestionAnswer, ElwoodQuestionAnswerOptions } from "./types.ts";

type Events = QuestionObservationEmitter & {
  on(event: "activity", handler: (event: ElwoodActivityEvent) => void): Unsubscribe;
};
export class SessionQuestions {
  readonly registry: QuestionRegistry;
  private adapter: QuestionAdapter | undefined;
  private reportFrameFailure: (() => void) | undefined;
  private readonly transaction: QuestionTransaction;
  private readonly closing: AbortSignal;
  constructor(
    agent: ElwoodAgentKind,
    elwoodSessionId: string,
    events: Events,
    terminal: ElwoodTerminal,
    inputSignal: () => AbortSignal,
    closing: AbortSignal,
  ) {
    this.closing = closing;
    const notifications = observeQuestionNotifications(events, elwoodSessionId, agent);
    this.registry = new QuestionRegistry(agent, elwoodSessionId, notifications);
    this.transaction = new QuestionTransaction(this.registry, terminal, inputSignal, closing);
    const refresh = () => {
      if (closing.aborted) return;
      const frame = readQuestionFrame(terminal);
      if (frame) {
        try {
          this.adapter?.render(frame);
        } catch (error) {
          if (error instanceof QuestionObserverFailure) notifications.reportFailure();
          else this.reportFrameFailure?.();
        }
      }
    };
    const offActivity = events.on("activity", (event) => {
      // Feeding our own notifications or failure diagnostic back into discovery can recurse.
      if (
        closing.aborted ||
        event.kind === "question" ||
        (event.kind === "warning" && event.label === "question_observer_failed")
      )
        return;
      try {
        if (!this.adapter?.observe(event)) return;
      } catch (error) {
        // Native state may already have changed. Refresh before reporting to the outer boundary.
        if (error instanceof QuestionObserverFailure) notifications.reportFailure();
        else if (event.agent === "claude" && event.source === "transcript") {
          refresh();
          throw error;
        }
      }
      refresh();
    });
    const offRender = subscribeRender(terminal, refresh);
    const shutdown = () => {
      this.transaction.revoke();
      offRender();
      offActivity();
      try {
        this.registry.shutdown();
      } catch {
        /* Shutdown owns cleanup even when a question observer throws. */
      }
    };
    closing.addEventListener("abort", shutdown, { once: true });
    if (closing.aborted) shutdown();
  }
  configure(factory: (registry: QuestionRegistry) => QuestionAdapter): void {
    if (!this.closing.aborted) this.adapter = factory(this.registry);
  }
  setFrameFailureReporter(report: () => void): void {
    this.reportFrameFailure = report;
  }
  blocksInput(): boolean {
    return (
      this.transaction.busy() || this.registry.hasPending() || this.adapter?.blocksInput() === true
    );
  }
  revoke(): void {
    this.transaction.revoke();
  }
  list() {
    return this.registry.list();
  }
  answer(
    requestId: string,
    answers: readonly ElwoodQuestionAnswer[],
    options?: ElwoodQuestionAnswerOptions,
  ) {
    return this.transaction.run(this.adapter, requestId, answers, options);
  }
}

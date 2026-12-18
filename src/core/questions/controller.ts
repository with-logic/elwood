/** Bind public question discovery, guarded answers and shutdown (PRD §5.10). */

import { subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { ElwoodActivityEvent, ElwoodAgentKind } from "../activity/index.ts";
import { onSessionActivity } from "../activity/session-observation.ts";
import type { Unsubscribe } from "../types.ts";
import type { QuestionAdapter, SettleOpening } from "./adapter.ts";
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
  readonly reportObserverFailure: ReturnType<typeof observeQuestionNotifications>["reportFailure"];
  private adapter: QuestionAdapter | undefined;
  private readonly transaction: QuestionTransaction;
  private readonly settleOpening: SettleOpening = (evidence) =>
    this.transaction.settleOpening(evidence);
  private reportRenderObserverFailure: (() => void) | undefined;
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
    this.reportObserverFailure = notifications.reportFailure;
    this.registry = new QuestionRegistry(agent, elwoodSessionId, notifications);
    this.transaction = new QuestionTransaction(this.registry, terminal, inputSignal, closing);
    this.registry.nativeClosed = (matches) => this.transaction.nativeClosed(matches);
    this.registry.pendingOpeningKey = () => this.transaction.pendingOpeningKey();
    const refresh = () => {
      if (closing.aborted) return;
      const frame = readQuestionFrame(terminal);
      if (frame) {
        try {
          this.adapter?.render(frame, this.settleOpening);
        } catch (error) {
          if (error instanceof QuestionObserverFailure) notifications.reportFailure();
          else this.reportRenderObserverFailure?.();
        }
      }
    };
    const offActivity = onSessionActivity(events, (event) => {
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
        if (error instanceof QuestionObserverFailure) notifications.reportFailure();
        /* Native state may already have changed before a public observer failed. */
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
  setRenderObserverFailureReporter(report: () => void): void {
    this.reportRenderObserverFailure = report;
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

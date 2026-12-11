/** Content-free live question diagnostics (PRD §5.4 and §5.10). */
import type { ElwoodAgentKind } from "../activity/index.ts";

export type QuestionAutomationDisabledWarning = {
  readonly elwoodSessionId: string;
  readonly agent: "codex";
  readonly source: "lifecycle";
  readonly code: "question_automation_disabled";
  readonly severity: "warning";
  readonly message: string;
  readonly raw: string;
};

export type QuestionObserverFailurePhase = "question" | "activity";

export type QuestionObserverFailedWarning = {
  readonly elwoodSessionId: string;
  readonly agent: ElwoodAgentKind;
  readonly source: "lifecycle";
  readonly code: "question_observer_failed";
  readonly severity: "warning";
  readonly message: "A question notification failed; native question ownership was preserved.";
  readonly phase: QuestionObserverFailurePhase;
  readonly raw: `question_observer_failed phase=${QuestionObserverFailurePhase}`;
};

/** Allow late tool results 30 seconds on a continuously idle composer. This recovery policy
 * bounds how long a missing result can hold queued input after a dismissal (PRD §5.10). */
export const questionIdleLimitSeconds = 30;

/** The verified idle composer outlasted the bound for a missing Claude question result. */
export function questionEndUnconfirmedWarning(elwoodSessionId: string) {
  return Object.freeze({
    elwoodSessionId,
    agent: "claude",
    source: "terminal",
    severity: "warning",
    code: "question_end_unconfirmed",
    raw: "question_end_unconfirmed",
    message: `Claude returned to its idle composer for ${questionIdleLimitSeconds} seconds without confirming the question's end. Elwood released the question.`,
  } as const);
}

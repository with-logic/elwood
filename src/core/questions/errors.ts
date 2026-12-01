/** Public question failures for provider-independent control code (PRD §10). */
import { type ElwoodError, elwoodError } from "../errors.ts";
export type QuestionErrorCode =
  | "question_not_found"
  | "invalid_question_answer"
  | "question_answer_failed";

export function questionError(
  code: QuestionErrorCode,
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): ElwoodError {
  return elwoodError(code, message, details);
}

export type QuestionFailureCategory =
  | "frame_wait"
  | "adapter"
  | "terminal_write"
  | "native_acceptance"
  | "aborted";

/** What an answer attempt had started writing to the native dialog when it failed (PRD §5.10). */
export type QuestionDialogState = "untouched" | "staged" | "submitted";

/** Fixed diagnostics never carry a caller's answer or a raw exception. A failed attempt reports
 * both its category and dialog state; a call that starts no attempt reports neither. */
export function questionAnswerFailed(attempt?: {
  readonly category: QuestionFailureCategory;
  readonly state: QuestionDialogState;
}) {
  return questionError(
    "question_answer_failed",
    "The native question answer could not be confirmed. Refresh pending questions and inspect the terminal before retrying.",
    { ...attempt },
  );
}

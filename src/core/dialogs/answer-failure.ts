/** Rejects a structured native dialog answer with its public failure category (PRD §10). */
import { elwoodError } from "../errors.ts";

export type AnswerFailureCategory =
  | "busy"
  | "aborted"
  | "frame"
  | "terminal_write"
  | "terminal_exit"
  | "native_acceptance";

/** The `dialog_answer_failed` error an answer rejects with, carrying only its category. */
export const answerFailure = (category: AnswerFailureCategory) =>
  elwoodError("dialog_answer_failed", "Elwood could not verify the native dialog answer.", {
    category,
  });

/**
 * Answers a listed Codex update request with one of its skip choices, and never with
 * `Update now` (PRD §5.13 "Codex update answers", C-ATTN-13).
 */
import { answerFailure } from "../../core/dialogs/trust-answer/io.ts";
import { answerOptions } from "../../core/dialogs/trust-answer/options.ts";
import type {
  ElwoodDialogAnswerOptions,
  ElwoodUpdateDialogRequest,
} from "../../core/dialogs/types.ts";
import { elwoodError } from "../../core/errors.ts";
import { deadlineClock, scheduleDeadline } from "../../core/timers.ts";
import { skipRows } from "./selection.ts";
import type { CodexUpdateAnswerAttempt } from "./types.ts";

/** Starts the host's skip with a row of the offer on screen, or undefined when it cannot. */
export type StartCodexUpdateAnswer = (label: string) => CodexUpdateAnswerAttempt | undefined;

export class CodexUpdateAnswers {
  private readonly start: StartCodexUpdateAnswer;
  private pending = false;

  constructor(start: StartCodexUpdateAnswer) {
    this.start = start;
  }

  /** Resolves once Codex shows it took the key of `choiceId`, a skip choice of `request`. */
  async answer(
    request: ElwoodUpdateDialogRequest,
    choiceId: string,
    options?: ElwoodDialogAnswerOptions,
  ): Promise<void> {
    const choice = request.choices.find(({ id }) => id === choiceId);
    if (!(choice && skipRows(request.choices).includes(choice)))
      throw elwoodError("invalid_dialog_answer", "The native dialog choice is invalid.");
    const { signal, timeoutMs } = answerOptions(options);
    if (this.pending) throw answerFailure("busy");
    if (signal.aborted) throw answerFailure("aborted");
    const attempt = this.start(choice.label);
    if (!attempt) throw answerFailure("frame");
    this.pending = true;
    const abort = () => attempt.cancel("aborted");
    signal.addEventListener("abort", abort, { once: true });
    const clearDeadline = scheduleDeadline(
      { deadlineAtMs: deadlineClock.now() + timeoutMs, initialDelayMs: timeoutMs },
      () => attempt.cancel(attempt.keyWritten() ? "native_acceptance" : "frame"),
      deadlineClock,
    );
    try {
      const result = await attempt.result;
      if (result !== "answered") throw answerFailure(result);
    } finally {
      clearDeadline();
      signal.removeEventListener("abort", abort);
      this.pending = false;
    }
  }
}

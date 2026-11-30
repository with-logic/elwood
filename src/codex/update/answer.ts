/**
 * Answers a listed Codex update request with one of its skip choices, and never with
 * `Update now` (PRD §5.13 "Codex update answers", C-ATTN-13).
 */
import { answerFailure } from "../../core/dialogs/answer-failure.ts";
import { answerOptions } from "../../core/dialogs/answer-options.ts";
import type { ElwoodDialogAnswerOptions } from "../../core/dialogs/types.ts";
import { elwoodError } from "../../core/errors.ts";
import { deadlineClock, scheduleDeadline } from "../../core/timers.ts";
import {
  nativeRenderEvidenceIntact,
  onNativeRenderEvidenceInvalidated,
  ptyOutputPending,
  settledNativeSnapshot,
} from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { CodexUpdateAnswerProof } from "./answer-evidence.ts";
import {
  codexUpdateOfferKey,
  type ListedCodexUpdate,
  readCodexUpdateOffer,
} from "./dialog-request.ts";
import { skipRows } from "./selection.ts";
import type { CodexUpdateAnswerAttempt } from "./types.ts";

/** Starts the host's skip with a row of the offer on screen, or undefined when it cannot. */
export type StartCodexUpdateAnswer = (
  proof: CodexUpdateAnswerProof,
) => CodexUpdateAnswerAttempt | undefined;

export class CodexUpdateAnswers {
  private readonly start: StartCodexUpdateAnswer;
  private readonly terminal: () => ElwoodTerminal;
  private pendingRequestId: string | undefined;

  constructor(start: StartCodexUpdateAnswer, terminal: () => ElwoodTerminal) {
    this.start = start;
    this.terminal = terminal;
  }

  /** The list entry may close before Codex confirms a pending key. */
  isPending(requestId: string): boolean {
    return this.pendingRequestId !== undefined && this.pendingRequestId === requestId;
  }

  /** Resolves once Codex shows it took the key of `choiceId`, a skip choice of `request`. */
  async answer(
    { request, offer, key }: ListedCodexUpdate,
    choiceId: string,
    options?: ElwoodDialogAnswerOptions,
  ): Promise<void> {
    if (this.pendingRequestId !== undefined) throw answerFailure("busy");
    const choice = offer.rows[request.choices.findIndex(({ id }) => id === choiceId)];
    if (!(choice && skipRows(offer.rows).includes(choice)))
      throw elwoodError("invalid_dialog_answer", "The native dialog choice is invalid.");
    const { signal, timeoutMs } = answerOptions(options);
    if (signal.aborted) throw answerFailure("aborted");
    const terminal = this.terminal();
    const deadlineAtMs = deadlineClock.now() + timeoutMs;
    const beforeDeadline = () => deadlineClock.now() < deadlineAtMs;
    const attempt = this.start({
      choice,
      matchesOffer: (frame) => {
        const current = readCodexUpdateOffer(frame);
        return current !== undefined && codexUpdateOfferKey(current) === key;
      },
      confirms: (frame) => beforeDeadline() && settledNativeSnapshot(terminal)?.text === frame,
      waitingForOutput: () =>
        beforeDeadline() && nativeRenderEvidenceIntact(terminal) && ptyOutputPending(terminal),
    });
    if (!attempt) throw answerFailure("frame");
    this.pendingRequestId = request.id;
    const abort = () => attempt.cancel("aborted");
    signal.addEventListener("abort", abort, { once: true });
    const stopWatching = onNativeRenderEvidenceInvalidated(terminal, () => attempt.cancel("frame"));
    const clearDeadline = scheduleDeadline(
      { deadlineAtMs, initialDelayMs: timeoutMs },
      () => attempt.cancel(attempt.keyWritten() ? "native_acceptance" : "frame"),
      deadlineClock,
    );
    try {
      const result = await attempt.result;
      if (result !== "answered") throw answerFailure(result);
    } finally {
      stopWatching();
      clearDeadline();
      signal.removeEventListener("abort", abort);
      this.pendingRequestId = undefined;
    }
  }
}

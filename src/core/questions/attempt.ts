/** Track one answer's execution, native acknowledgement, and failure cleanup (PRD §4). */
import { untilQuestionAbort } from "./abort.ts";
import type { QuestionAdapter } from "./adapter.ts";
import { questionDeadline } from "./deadline.ts";
import {
  type QuestionDialogState,
  type QuestionFailureCategory,
  questionAnswerFailed,
} from "./errors.ts";
import type { QuestionIo, QuestionWriteEffect } from "./io.ts";
import type { QuestionRegistry } from "./registry.ts";
import type { ElwoodQuestionRequest } from "./types.ts";
import type { ValidatedQuestionAnswer } from "./validate.ts";

export class QuestionAttempt {
  failureCategory: QuestionFailureCategory = "frame_wait";
  /** What has started to be written to the native dialog. */
  private state: QuestionDialogState = "untouched";
  /** A close that stopped the live attempt: the CLI's own, or one Elwood decided. */
  private closedCategory: "native_acceptance" | "adapter" | undefined;
  private nativeAccepted = false;
  private adapterFinished = false;
  private completed = false;
  private wake: (() => void) | undefined;
  private readonly stopDeadline: () => void;
  private readonly off: () => void;
  private readonly request: ElwoodQuestionRequest;
  private readonly operation: AbortController;
  private readonly signal: AbortSignal;
  private readonly registry: QuestionRegistry;
  constructor(
    request: ElwoodQuestionRequest,
    operation: AbortController,
    signal: AbortSignal,
    registry: QuestionRegistry,
    timeoutMs: number,
  ) {
    this.request = request;
    this.operation = operation;
    this.signal = signal;
    this.registry = registry;
    this.stopDeadline = questionDeadline(timeoutMs, () => operation.abort(questionAnswerFailed()));
    this.off = registry.onClose((requestId, reason, byElwood) => {
      if (requestId !== request.id) return;
      if (reason === "answered") {
        this.nativeAccepted = true;
        this.finishIfAccepted();
        this.wake?.();
      } else {
        // An earlier stop by the caller, deadline, raw keys, interruption or shutdown keeps its
        // category.
        if (!signal.aborted) this.closedCategory = byElwood ? "adapter" : "native_acceptance";
        operation.abort(questionAnswerFailed());
      }
    });
  }
  /** A physical write is about to start. */
  dispatched(effect: QuestionWriteEffect | undefined): void {
    if (effect === "submits") this.state = "submitted";
    else if (this.state === "untouched") this.state = "staged";
  }
  assertLive(): void {
    const requestAvailable = this.registry.get(this.request.id) !== undefined;
    const requestAvailableOrAccepted = this.nativeAccepted || requestAvailable;
    if (this.signal.aborted || !requestAvailableOrAccepted) throw questionAnswerFailed();
  }
  async execute(
    adapter: QuestionAdapter,
    answers: readonly ValidatedQuestionAnswer[],
    io: QuestionIo,
  ): Promise<void> {
    this.assertLive();
    await io.wait(() => true);
    this.failureCategory = "adapter";
    await untilQuestionAbort(adapter.answer(this.request, answers, io), this.signal);
    this.adapterFinished = true;
    this.failureCategory = "native_acceptance";
    this.finishIfAccepted();
    await this.waitForNativeAcceptance();
    if (!this.completed) throw questionAnswerFailed();
  }
  failure(): Error {
    const category =
      this.closedCategory ?? (this.signal.aborted ? "aborted" : this.failureCategory);
    // Retiring emits Elwood's own closed edge; stop listening so it is not read as a close.
    this.off();
    if (this.registry.hasStartedWriteBeyondOpening(this.request) && !this.nativeAccepted) {
      try {
        this.registry.retireUnconfirmed(this.request.id);
      } catch {
        // Observer failures cannot restore native authority or expose answer-bearing causes.
      }
    }
    return questionAnswerFailed({ category, state: this.state });
  }
  dispose(): void {
    if (this.wake) this.signal.removeEventListener("abort", this.wake);
    this.operation.abort();
    this.stopDeadline();
    this.off();
  }
  private async waitForNativeAcceptance(): Promise<void> {
    if (this.nativeAccepted) return;
    await new Promise<void>((resolve) => {
      this.wake = () => resolve();
      this.signal.addEventListener("abort", this.wake, { once: true });
      if (this.signal.aborted) resolve();
    });
  }

  private finishIfAccepted(): void {
    if (!(this.nativeAccepted && this.adapterFinished) || this.signal.aborted) return;
    this.completed = true;
    this.stopDeadline();
  }
}

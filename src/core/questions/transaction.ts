/** Own one answer attempt until native acceptance or revocation (PRD §4). */
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { QuestionAdapter, SettleOpening } from "./adapter.ts";
import { QuestionAttempt } from "./attempt.ts";
import { questionAnswerFailed, questionError } from "./errors.ts";
import { questionInput } from "./input.ts";
import type { QuestionRegistry } from "./registry.ts";
import type { ElwoodQuestionAnswer, ElwoodQuestionAnswerOptions } from "./types.ts";
import { questionTimeoutMs, validateQuestionAnswers } from "./validate.ts";

type Reservation = {
  readonly requestId: string;
  readonly nativeKey: string | undefined;
  inFlightWrites: number;
  awaitingOpeningEvidence: (() => boolean) | undefined;
  openingWriteInFlight: boolean;
};

export class QuestionTransaction {
  private active: AbortController | undefined;
  private reservation: Reservation | undefined;
  private readonly registry: QuestionRegistry;
  private readonly terminal: ElwoodTerminal;
  private readonly inputSignal: () => AbortSignal;
  private readonly closing: AbortSignal;
  constructor(
    registry: QuestionRegistry,
    terminal: ElwoodTerminal,
    inputSignal: () => AbortSignal,
    closing: AbortSignal,
  ) {
    this.registry = registry;
    this.terminal = terminal;
    this.inputSignal = inputSignal;
    this.closing = closing;
  }
  busy(): boolean {
    return this.isBusy();
  }
  pendingOpeningKey(): string | undefined {
    const reservation = this.reservation;
    return reservation?.awaitingOpeningEvidence ? reservation.nativeKey : undefined;
  }
  readonly settleOpening: SettleOpening = (evidence) => {
    const reservation = this.reservation;
    if (!reservation?.awaitingOpeningEvidence?.()) return undefined;
    reservation.awaitingOpeningEvidence = undefined;
    return evidence === "composer" ? reservation.nativeKey : undefined;
  };
  nativeClosed(matches: (nativeKey: string) => boolean): void {
    const reservation = this.reservation;
    if (
      reservation?.awaitingOpeningEvidence &&
      reservation.nativeKey !== undefined &&
      matches(reservation.nativeKey)
    )
      reservation.awaitingOpeningEvidence = undefined;
  }
  revoke(): void {
    this.active?.abort(questionAnswerFailed());
  }
  /** Resolves after adapter completion AND native answered closure; revocation, cancellation,
   * deadline, or unconfirmed writes reject without permitting replay of uncertain input. */
  async run(
    adapter: QuestionAdapter | undefined,
    requestId: string,
    answers: readonly ElwoodQuestionAnswer[],
    options?: ElwoodQuestionAnswerOptions,
  ): Promise<void> {
    // Reject overlap before reading caller getters; the final check catches their reentry.
    if (
      this.active ||
      this.reservation?.openingWriteInFlight ||
      this.reservation?.awaitingOpeningEvidence
    )
      throw questionAnswerFailed();
    const request = this.registry.get(requestId);
    if (!request)
      throw questionError(
        "question_not_found",
        "The native question request is no longer available.",
      );
    const timeoutMs = questionTimeoutMs(options);
    const validated = validateQuestionAnswers(request, answers);
    this.releaseSettledReservation();
    const operation = new AbortController();
    const signal = this.operationSignal(operation, options);
    // Caller getters can reenter run() before this attempt installs its owner.
    if (this.isBusy() || !adapter) throw questionAnswerFailed();
    this.active = operation;
    const reservation: Reservation = {
      requestId,
      nativeKey: this.registry.keyFor(requestId),
      inFlightWrites: 0,
      awaitingOpeningEvidence: undefined,
      openingWriteInFlight: false,
    };
    const attempt = new QuestionAttempt(request, operation, signal, this.registry, timeoutMs);
    const io = questionInput(
      this.terminal,
      this.registry,
      request,
      signal,
      () => attempt.assertLive(),
      {
        started: (effect, hasFreshOpeningPaint) => {
          attempt.dispatched(effect);
          reservation.openingWriteInFlight = hasFreshOpeningPaint !== undefined;
          if (hasFreshOpeningPaint) reservation.awaitingOpeningEvidence = hasFreshOpeningPaint;
          else {
            reservation.awaitingOpeningEvidence = undefined;
            this.registry.recordWriteStartBeyondOpening(request);
          }
          this.reservation = reservation;
          reservation.inFlightWrites++;
        },
        settled: () => {
          reservation.inFlightWrites--;
          reservation.openingWriteInFlight = false;
          this.releaseSettledReservation();
        },
        failed: () => {
          attempt.failureCategory = "terminal_write";
        },
      },
    );
    try {
      await attempt.execute(adapter, validated, io);
    } catch {
      throw attempt.failure();
    } finally {
      attempt.dispose();
      this.active = undefined;
      this.releaseSettledReservation();
    }
  }
  private isBusy(): boolean {
    const reservation = this.reservation;
    // An opener holds the lane while the write or its native outcome is unsettled.
    // Retired requests retain ownership until native closure.
    return (
      this.active !== undefined ||
      (reservation !== undefined &&
        (reservation.inFlightWrites > 0 ||
          reservation.awaitingOpeningEvidence !== undefined ||
          (this.registry.keyFor(reservation.requestId) !== undefined &&
            this.registry.get(reservation.requestId) === undefined)))
    );
  }
  private releaseSettledReservation(): void {
    if (!this.isBusy()) this.reservation = undefined;
  }
  private operationSignal(
    operation: AbortController,
    options?: ElwoodQuestionAnswerOptions,
  ): AbortSignal {
    try {
      const callerSignal = options?.signal;
      return AbortSignal.any([
        operation.signal,
        this.closing,
        this.inputSignal(),
        ...(callerSignal === undefined ? [] : [callerSignal]),
      ]);
    } catch {
      throw questionError("invalid_question_answer", "The question answer options are invalid.");
    }
  }
}

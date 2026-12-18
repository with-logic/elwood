/** Reconcile committed Codex native question lifecycle records (PRD §4). */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { isRecord } from "../../core/predicates.ts";
import { questionAnswerFailed } from "../../core/questions/errors.ts";
import type { QuestionCloseReason } from "../../core/questions/types.ts";
import type { ValidatedQuestionAnswer } from "../../core/questions/validate.ts";
import { payloadOf } from "../transcript/payload.ts";
import { isTurnEndPayload } from "../transcript/rollout-boundary.ts";
import { type Candidate, CandidateStore } from "./candidate-store.ts";
import {
  jsonRecord,
  questionCall,
  questionEnvelope,
  questionReplies,
  queuedCallKeyPrefix,
} from "./records.ts";

export type { Candidate } from "./candidate-store.ts";

const nativeOpeningCancellation =
  /^(?:(?:Tool call|request_user_input(?:_async)?) )?was cancelled before receiving a response\.?$/;

export class CodexQuestionCandidates extends CandidateStore {
  /** Advancing this generation retires pending-screen evidence at turn end or disable. */
  get questionEpoch(): number {
    return this.mutationEpoch;
  }
  /** Bind before driver input; the transaction signal releases values after native closure. */
  expectAnswer(
    candidate: Candidate,
    answers: readonly ValidatedQuestionAnswer[],
    signal: AbortSignal,
  ): () => void {
    if (this.candidates.get(candidate.nativeKey) !== candidate) throw questionAnswerFailed();
    return this.expectations.expect(candidate, answers, signal);
  }
  observe(event: ElwoodActivityEvent): boolean {
    return this.batchNotifications(() => this.observeNative(event));
  }
  closeFromScreen(nativeKey: string): void {
    if (nativeKey !== this.registry.pendingOpeningKey?.()) this.close(nativeKey, "unavailable");
  }
  private observeNative(event: ElwoodActivityEvent): boolean {
    if (event.agent !== "codex" || event.source !== "transcript") return false;
    const payload = payloadOf(event.raw);
    if (!payload) return false;
    if (isTurnEndPayload(payload)) return this.endTurn();
    const native = questionEnvelope(payload);
    if (native) {
      if (this.disabled) return this.reserveOpaqueReservation();
      try {
        const call = questionCall(payload);
        return call ? this.reconcileCallCandidates(call) : this.unsupported(native);
      } catch {
        return this.disable();
      }
    }
    let changed = this.replies(payload);
    const callId = payload["call_id"];
    if (payload["type"] === "function_call_output" && typeof callId === "string")
      changed = this.output(callId, payload) || changed;
    return changed;
  }
  private replies(payload: Record<string, unknown>): boolean {
    if (this.disabled) {
      this.registry.nativeClosed?.((key) =>
        questionReplies(payload).some((reply) => reply.questionItemId === key),
      );
      return false;
    }
    let changed = false;
    const replies = questionReplies(payload);
    for (const { questionItemId: nativeKey } of replies) {
      const candidate = this.candidates.get(nativeKey);
      if (candidate && !candidate.queued) continue;
      const closeReason: QuestionCloseReason =
        !candidate || this.expectations.isQueuedReplyAccepted(candidate, replies)
          ? "answered"
          : "unavailable";
      this.registry.nativeClosed?.((key) => key === nativeKey);
      changed = this.close(nativeKey, closeReason) || changed;
    }
    return changed;
  }
  private unsupported(payload: Record<string, unknown>): boolean {
    let changed = this.reserveOpaqueReservation();
    const callId = payload["type"] === "function_call" ? payload["call_id"] : payload["id"];
    this.authority.supersede(callId);
    for (const candidate of this.candidates.values()) {
      if (candidate.callId === callId) {
        this.close(candidate.nativeKey, "adapter_unavailable");
        changed = true;
      }
    }
    return changed;
  }
  private endTurn(): boolean {
    this.mutationEpoch += 1;
    const pendingOpening = this.registry.pendingOpeningKey?.();
    const changed = this.hasReservation();
    // A turn boundary does not identify the queued item whose opener is still unsettled.
    for (const nativeKey of [...this.candidates.keys()]) {
      if (nativeKey !== pendingOpening) this.close(nativeKey, "unavailable");
    }
    return this.clearOpaqueReservation() || changed;
  }
  private output(callId: string, payload: Record<string, unknown>): boolean {
    const candidates = [...this.candidates.values()].filter(
      (candidate) => candidate.callId === callId,
    );
    const pendingOpening = this.registry.pendingOpeningKey?.();
    const owningOpening = pendingOpening?.startsWith(queuedCallKeyPrefix(callId))
      ? pendingOpening
      : undefined;
    if (candidates.length === 0 && owningOpening === undefined) return false;
    const output = payload["output"];
    const result = jsonRecord(output);
    const cancelled =
      typeof output === "string" && output.includes("was cancelled before receiving a response");
    if (owningOpening !== undefined) {
      const closedOpening = result
        ? result["accepted"] === false
        : typeof output === "string" && nativeOpeningCancellation.test(output.trim());
      if (closedOpening) this.registry.nativeClosed?.((key) => key === owningOpening);
      else if (result?.["accepted"] !== true) return false;
    }
    let changed = false;
    for (const candidate of candidates) {
      if (candidate.queued && result?.["accepted"] === true) {
        changed = this.accept(candidate) || changed;
        continue;
      }
      const closeReason = this.outputCloseReason(candidate, result?.["answers"], cancelled);
      changed = this.close(candidate.nativeKey, closeReason) || changed;
    }
    return changed;
  }
  private outputCloseReason(
    candidate: Candidate,
    answers: unknown,
    cancelled: boolean,
  ): QuestionCloseReason {
    const hasAnswersForEveryQuestion =
      !candidate.queued &&
      (this.expectations.matchesOwnedBlockingAnswers(candidate, answers) ??
        (isRecord(answers) &&
          candidate.questions.every((question) => {
            const answer = answers[question.nativeId];
            return (
              isRecord(answer) &&
              Array.isArray(answer["answers"]) &&
              answer["answers"].some((value) => typeof value === "string" && value.trim())
            );
          })));
    if (hasAnswersForEveryQuestion) return "answered";
    return cancelled ? "cancelled" : "unavailable";
  }
}

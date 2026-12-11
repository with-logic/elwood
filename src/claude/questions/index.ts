/** Correlate Claude hooks with native questionnaire ownership (PRD §5.10, §6.1; C-QUESTION-03). */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import type { QuestionAdapter, QuestionFrame, QuestionIo } from "../../core/questions/adapter.ts";
import { QuestionNotificationErrors } from "../../core/questions/notification-errors.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type {
  ElwoodQuestionRequest,
  QuestionCloseReason,
  QuestionDefinition,
} from "../../core/questions/types.ts";
import type { ValidatedQuestionAnswer } from "../../core/questions/validate.ts";
import { claudeDialogInputGraceMs } from "../dialog-input-grace.ts";
import { isQuestions } from "../validate/tool-values.ts";
import { claudeCloseReason } from "./acceptance.ts";
import { answerCandidate } from "./answer-candidate.ts";
import {
  type Candidate,
  candidateForRequestHook,
  candidatePanel,
  composerClosesCandidate,
  isLiveEmptyComposer,
} from "./candidate.ts";
import { completedQuestion, dismissedQuestion } from "./hook-evidence.ts";
import { questionFrameHoldsInput } from "./screen.ts";
import { ClaudeQuestionToolIndex } from "./tool-index.ts";
import { QuestionTurnHistory, type QuestionTurnSource } from "./turn-end.ts";

export class ClaudeQuestionAdapter implements QuestionAdapter {
  private readonly notifications = new QuestionNotificationErrors();
  private readonly candidates = new Map<string, Candidate>();
  private readonly toolIndex = new ClaudeQuestionToolIndex(this.candidates);
  private held = false;
  private lastNativeQuestions: readonly QuestionDefinition[] | undefined;
  private readonly registry: QuestionRegistry;
  readonly turns: QuestionTurnHistory;
  constructor(registry: QuestionRegistry, source?: QuestionTurnSource) {
    this.turns = new QuestionTurnHistory(source);
    this.registry = registry;
  }
  observe(event: ElwoodActivityEvent, bind?: (candidate: Candidate) => void): boolean {
    return this.notifications.run(() => this.observeHook(event, bind));
  }
  private observeHook(event: ElwoodActivityEvent, bind?: (candidate: Candidate) => void): boolean {
    if (event.source !== "hook") {
      const candidate = dismissedQuestion(this.toolIndex, event);
      if (!candidate) return false;
      this.close(candidate, "cancelled");
      return true;
    }
    if (event.kind !== "hook") return false;
    if (event.hookEventName === "SessionEnd") {
      const changed = Boolean(this.candidates.size || this.held || this.registry.hasPending());
      for (const candidate of this.candidates.values()) this.toolIndex.retire(candidate);
      this.candidates.clear();
      this.held = false;
      this.notifications.capture(() => this.registry.clear("unavailable"));
      return changed;
    }
    const hook = record(event.raw);
    if (hook["tool_name"] !== "AskUserQuestion") return false;
    const input = record(hook["tool_input"]);
    const questions = input["questions"];
    if (!isQuestions(questions)) return false;
    const hookEventName = hook["hook_event_name"];
    if (
      hookEventName === "PostToolUse" ||
      hookEventName === "PostToolUseFailure" ||
      hookEventName === "PermissionDenied"
    ) {
      const candidate = completedQuestion(this.candidates, hook, questions, this.toolIndex);
      if (!candidate) return false;
      this.close(candidate, claudeCloseReason(hookEventName, hook, candidate.expectedAnswers));
      return true;
    }
    if (hookEventName !== "PreToolUse" && hookEventName !== "PermissionRequest") return false;
    const candidate = candidateForRequestHook(
      hook,
      questions,
      this.candidates,
      this.registry,
      this.lastNativeQuestions,
      this.turns,
      bind,
    );
    if (!candidate) return false;
    this.turns.observeCandidate(candidate);
    const key = candidate.nativeKey;
    const existing = this.candidates.get(key);
    if (existing === candidate) return false;
    if (existing) this.toolIndex.retire(existing);
    const previous = this.registry.find(key);
    this.candidates.set(key, candidate);
    if (previous)
      this.notifications.capture(() => this.registry.closeForElwood(previous.id, "unavailable"));
    return true;
  }
  captureTurnEnd(promptId: string | undefined) {
    return this.turns.capture(this.candidates, promptId, (candidate) =>
      this.close(candidate, "unavailable"),
    );
  }
  isLive(candidate: Candidate): boolean {
    return this.candidates.get(candidate.nativeKey) === candidate;
  }
  /** A denial may cover indistinguishable candidates, but never a later replacement. */
  withdraw(owners: readonly Candidate[]): void {
    this.notifications.run(() => {
      for (const candidate of owners) {
        if (!this.isLive(candidate)) continue;
        candidate.publishable = false;
        const request = this.registry.find(candidate.nativeKey);
        if (request) this.notifications.capture(() => this.registry.retireUnconfirmed(request.id));
      }
    });
  }
  get hasCandidates(): boolean {
    return this.candidates.size > 0;
  }
  expireIdleQuestions(stillCurrent: () => boolean): void {
    this.notifications.run(() => {
      for (const candidate of [...this.candidates.values()]) {
        if (this.candidates.get(candidate.nativeKey) !== candidate) continue;
        // A close observer can synchronously renew the same candidate with a fresh hook.
        if (!stillCurrent()) return;
        this.close(candidate, "expired");
      }
    });
  }
  private close(candidate: Candidate, reason: QuestionCloseReason | "expired"): void {
    const request = this.registry.find(candidate.nativeKey);
    this.toolIndex.retire(candidate);
    this.candidates.delete(candidate.nativeKey);
    if (request)
      this.notifications.capture(() =>
        reason === "expired"
          ? this.registry.closeForElwood(request.id, "unavailable")
          : this.registry.close(request.id, reason),
      );
  }
  render(frame: QuestionFrame, pending?: ReadonlySet<Candidate>): void {
    this.notifications.run(() => this.renderCandidates(frame, pending));
  }
  private renderCandidates(
    frame: QuestionFrame,
    pending: ReadonlySet<Candidate> | undefined,
  ): void {
    this.held = questionFrameHoldsInput(frame);
    const panels = [...this.candidates.values()]
      .filter((candidate) => !pending?.has(candidate))
      .map((candidate) => candidatePanel(frame, candidate, this.held));
    const matching = panels.filter((panel) => panel.matchesNativePanel);
    if (matching.length > 1) {
      // The UI has no native ID: ambiguity cannot grant or retain answer authority.
      for (const { candidate } of matching) {
        const request = this.registry.find(candidate.nativeKey);
        if (request) this.notifications.capture(() => this.registry.retireUnconfirmed(request.id));
      }
      return;
    }
    const hasLiveEmptyComposer = isLiveEmptyComposer(frame);
    for (const { candidate, screen, matchesNativePanel } of panels) {
      if (this.candidates.get(candidate.nativeKey) !== candidate) continue;
      if (matchesNativePanel) candidate.seenChrome = true;
      if (screen?.kind === "question") {
        this.lastNativeQuestions = candidate.questions;
        candidate.inputReadyAtMs ??= performance.now() + claudeDialogInputGraceMs;
      }
      if (hasLiveEmptyComposer && composerClosesCandidate(candidate)) {
        this.close(candidate, "unavailable");
        continue;
      }
      if (
        this.held &&
        candidate.publishable &&
        screen?.kind === "question" &&
        !this.registry.find(candidate.nativeKey)
      )
        this.notifications.capture(() =>
          this.registry.publish(candidate.nativeKey, "blocking", candidate.questions),
        );
    }
  }
  blocksInput(): boolean {
    return this.hasCandidates || this.held;
  }
  answer(
    request: ElwoodQuestionRequest,
    answers: readonly ValidatedQuestionAnswer[],
    io: QuestionIo,
  ) {
    return answerCandidate(this.candidates, this.registry, request, answers, io);
  }
}

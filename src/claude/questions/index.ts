/** Correlate Claude hooks with native questionnaire ownership (PRD §5.10, §6.1; C-QUESTION-03). */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import type { QuestionAdapter, QuestionFrame, QuestionIo } from "../../core/questions/adapter.ts";
import { questionAnswerFailed } from "../../core/questions/errors.ts";
import { QuestionNotificationErrors } from "../../core/questions/notification-errors.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type {
  ElwoodQuestionRequest,
  QuestionCloseReason,
  QuestionDefinition,
} from "../../core/questions/types.ts";
import type { ValidatedQuestionAnswer } from "../../core/questions/validate.ts";
import { claudeDialogInputGraceMs } from "../dialog-input-grace.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import { isQuestions } from "../validate/tool-values.ts";
import { claudeCloseReason, claudeExpectedAnswers } from "./acceptance.ts";
import { driveClaudeQuestions } from "./answer.ts";
import { bindClaudeQuestionAnswers } from "./bind-answers.ts";
import {
  type Candidate,
  candidatePanel,
  composerClosesCandidate,
  createCandidate,
  hasPendingHook,
  isLiveEmptyComposer,
} from "./candidate.ts";
import { matchesOpeningHook, observeOpeningMirror } from "./correlation.ts";
import { completedQuestion, dismissedQuestion, isUnblockedStopResult } from "./hook-evidence.ts";
import { waitForClaudeQuestionInput } from "./input-grace.ts";
import { questionFrameHoldsInput } from "./screen.ts";
import { deferCandidateClosures } from "./stop-closure.ts";
import { ClaudeQuestionToolIndex } from "./tool-index.ts";

export class ClaudeQuestionAdapter implements QuestionAdapter {
  private readonly notifications = new QuestionNotificationErrors();
  private readonly candidates = new Map<string, Candidate>();
  private readonly toolIndex = new ClaudeQuestionToolIndex(this.candidates);
  private held = false;
  private lastNativeQuestions: readonly QuestionDefinition[] | undefined;
  private readonly registry: QuestionRegistry;
  constructor(registry: QuestionRegistry) {
    this.registry = registry;
  }
  observe(event: ElwoodActivityEvent): boolean {
    return this.notifications.run(() => this.observeHook(event));
  }
  private observeHook(event: ElwoodActivityEvent): boolean {
    if (event.source !== "hook") {
      const candidate = dismissedQuestion(this.toolIndex, event);
      if (!candidate) return false;
      this.close(candidate, "cancelled");
      return true;
    }
    if (isUnblockedStopResult(event)) {
      const changed = Boolean(this.candidates.size || this.held || this.registry.hasPending());
      this.held = false;
      const close = (candidate: Candidate) => this.close(candidate, "unavailable");
      if (deferCandidateClosures(event, this.candidates, this.notifications, close)) return changed;
      for (const candidate of this.candidates.values()) this.toolIndex.retire(candidate);
      this.candidates.clear();
      this.notifications.capture(() => this.registry.clear("unavailable"));
      return changed;
    }
    if (event.kind !== "hook") return false;
    const hook = record(event.raw);
    if (hook["tool_name"] !== "AskUserQuestion") return false;
    const questions = record(hook["tool_input"])["questions"];
    if (!isQuestions(questions)) return false;
    const hookEventName = hook["hook_event_name"];
    if (
      hookEventName === "PostToolUse" ||
      hookEventName === "PostToolUseFailure" ||
      hookEventName === "PermissionDenied"
    ) {
      const match = completedQuestion(this.candidates, hook, questions, this.toolIndex);
      if (!match) return false;
      this.close(match, claudeCloseReason(hookEventName, hook, match.expectedAnswers));
      return true;
    }
    if (hookEventName !== "PreToolUse" && hookEventName !== "PermissionRequest") return false;
    const toolUseId = hook["tool_use_id"];
    if (observeOpeningMirror(this.candidates, questions, hook)) return false;
    const nativeKey = typeof toolUseId === "string" ? toolUseId : JSON.stringify(questions);
    return this.replaceCandidate(nativeKey, questions, hook);
  }
  private replaceCandidate(
    nativeKey: string,
    questions: AskUserQuestionInput["questions"],
    hook: Readonly<Record<string, unknown>>,
  ): boolean {
    const existing = this.candidates.get(nativeKey);
    // Metadata mirrors cannot release an uncertain native answer reservation.
    if (existing && (existing.expectedAnswers !== undefined || this.registry.isRetired(nativeKey)))
      return false;
    const previous = this.registry.find(nativeKey);
    if (existing) this.toolIndex.retire(existing);
    this.candidates.set(
      nativeKey,
      createCandidate(nativeKey, questions, this.lastNativeQuestions, hook),
    );
    if (previous)
      this.notifications.capture(() => this.registry.closeForElwood(previous.id, "unavailable"));
    return true;
  }
  /** A caller resolved the hook; retain native correlation but withdraw automation authority. */
  withdraw(event: ElwoodActivityEvent): void {
    this.notifications.run(() => this.withdrawHook(event));
  }
  private withdrawHook(event: ElwoodActivityEvent): void {
    const hook = record(event.raw);
    const questions = record(hook["tool_input"])["questions"];
    if (!isQuestions(questions)) return;
    for (const candidate of this.candidates.values()) {
      if (!matchesOpeningHook(candidate, questions, hook)) continue;
      candidate.publishable = false;
      const request = this.registry.find(candidate.nativeKey);
      if (request) this.notifications.capture(() => this.registry.retireUnconfirmed(request.id));
    }
  }
  private close(candidate: Candidate, reason: QuestionCloseReason): void {
    const request = this.registry.find(candidate.nativeKey);
    this.toolIndex.retire(candidate);
    this.candidates.delete(candidate.nativeKey);
    if (request) this.notifications.capture(() => this.registry.close(request.id, reason));
  }
  render(frame: QuestionFrame, pendingHooks: Iterable<ElwoodActivityEvent> = []): void {
    this.notifications.run(() => this.renderCandidates(frame, pendingHooks));
  }
  private renderCandidates(
    frame: QuestionFrame,
    pendingHooks: Iterable<ElwoodActivityEvent>,
  ): void {
    this.held = questionFrameHoldsInput(frame);
    const pending = [...pendingHooks];
    const panels = [...this.candidates.values()]
      .filter((candidate) => !hasPendingHook(candidate, pending))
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
    return Boolean(this.candidates.size || this.held);
  }
  async answer(
    request: ElwoodQuestionRequest,
    answers: readonly ValidatedQuestionAnswer[],
    io: QuestionIo,
  ): Promise<void> {
    const nativeKey = this.registry.keyFor(request.id);
    const candidate = nativeKey === undefined ? undefined : this.candidates.get(nativeKey);
    if (candidate?.inputReadyAtMs === undefined) throw questionAnswerFailed();
    await waitForClaudeQuestionInput(candidate.inputReadyAtMs, io.signal);
    if (
      this.candidates.get(candidate.nativeKey) !== candidate ||
      this.registry.get(request.id) !== request
    )
      throw questionAnswerFailed();
    const bound = bindClaudeQuestionAnswers(request, answers);
    const expected = claudeExpectedAnswers(bound);
    // Elwood owns the questionnaire from its first guarded write.
    const own = () => {
      candidate.expectedAnswers = expected;
    };
    return driveClaudeQuestions(request, bound, {
      ...io,
      write: (input, matches, _, effect) => io.write(input, matches, own, effect),
    });
  }
}

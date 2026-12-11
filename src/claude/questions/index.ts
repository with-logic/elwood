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
import type { ClaudeHookResult } from "../hooks/index.ts";
import { sameClaudePrompt } from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import { isQuestions } from "../validate/tool-values.ts";
import { claudeCloseReason } from "./acceptance.ts";
import { answerCandidate } from "./answer-candidate.ts";
import {
  type Candidate,
  candidatePanel,
  composerClosesCandidate,
  createCandidate,
  isLiveEmptyComposer,
} from "./candidate.ts";
import { matchesCandidateHook } from "./correlation.ts";
import { bindQuestionHook, type QuestionHookBinding, settleQuestionHook } from "./hook-binding.ts";
import { completedQuestion, dismissedQuestionKey } from "./hook-evidence.ts";
import { questionFrameHoldsInput } from "./screen.ts";
export class ClaudeQuestionAdapter implements QuestionAdapter {
  private readonly notifications = new QuestionNotificationErrors();
  private readonly candidates = new Map<string, Candidate>();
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
      const key = dismissedQuestionKey(event);
      const candidate = key === undefined ? undefined : this.candidates.get(key);
      if (!candidate) return false;
      this.close(candidate, "cancelled");
      return true;
    }
    if (event.kind === "hook" && event.hookEventName === "SessionEnd") {
      const changed = Boolean(this.candidates.size || this.held || this.registry.hasPending());
      this.candidates.clear();
      this.held = false;
      this.notifications.capture(() => this.registry.clear("unavailable"));
      return changed;
    }
    if (event.kind === "turn_failure") {
      for (const candidate of this.candidates.values())
        if (sameClaudePrompt(event.turnId, candidate.promptId))
          this.close(candidate, "unavailable");
      return true;
    }
    return event.kind === "hook" && this.observeToolHook(record(event.raw));
  }
  private observeToolHook(hook: Readonly<Record<string, unknown>>): boolean {
    if (hook["tool_name"] !== "AskUserQuestion") return false;
    const questions = record(hook["tool_input"])["questions"];
    if (!isQuestions(questions) || questions.length === 0) return false;
    const hookEventName = hook["hook_event_name"];
    if (
      hookEventName === "PostToolUse" ||
      hookEventName === "PostToolUseFailure" ||
      hookEventName === "PermissionDenied"
    ) {
      const candidate = completedQuestion(this.candidates, hook, questions);
      if (!candidate) return false;
      this.close(candidate, claudeCloseReason(hookEventName, hook, candidate.expectedAnswers));
      return true;
    }
    if (hookEventName !== "PreToolUse" && hookEventName !== "PermissionRequest") return false;
    const toolUseId = hook["tool_use_id"];
    if (
      [...this.candidates.values()].some((candidate) =>
        matchesCandidateHook(candidate, questions, toolUseId, hookEventName),
      )
    )
      return false;
    const nativeKey = typeof toolUseId === "string" ? toolUseId : JSON.stringify(questions);
    return this.replaceCandidate(nativeKey, questions, hook["prompt_id"]);
  }
  private replaceCandidate(
    nativeKey: string,
    questions: AskUserQuestionInput["questions"],
    promptId: unknown,
  ): boolean {
    const existing = this.candidates.get(nativeKey);
    // Metadata mirrors cannot release an uncertain native answer reservation.
    if (existing && (existing.expectedAnswers !== undefined || this.registry.isRetired(nativeKey)))
      return false;
    const previous = this.registry.find(nativeKey);
    const candidate = createCandidate(nativeKey, questions, this.lastNativeQuestions, promptId);
    this.candidates.set(nativeKey, candidate);
    if (previous)
      this.notifications.capture(() => this.registry.closeForElwood(previous.id, "unavailable"));
    return true;
  }
  /** Capture identity before the Stop handler awaits the caller. An ensuing tool call may reuse its metadata. */
  captureStop(promptId: string | undefined): () => void {
    const held = [...this.candidates.values()].filter((candidate) =>
      sameClaudePrompt(promptId, candidate.promptId),
    );
    return () =>
      this.notifications.run(() => {
        for (const candidate of held)
          if (this.candidates.get(candidate.nativeKey) === candidate)
            this.close(candidate, "unavailable");
      });
  }
  bindHook(raw: unknown): QuestionHookBinding {
    const binding = bindQuestionHook(this.candidates, raw);
    for (const candidate of binding.targets) candidate.pendingHooks++;
    return binding;
  }
  settleHook(binding: QuestionHookBinding, result: ClaudeHookResult): void {
    this.notifications.run(() => {
      settleQuestionHook(
        this.candidates,
        binding,
        result,
        (candidate) => this.publish(candidate),
        (candidate) => {
          const request = this.registry.find(candidate.nativeKey);
          if (request)
            this.notifications.capture(() => this.registry.retireUnconfirmed(request.id));
        },
      );
    });
  }
  private close(candidate: Candidate, reason: QuestionCloseReason): void {
    const request = this.registry.find(candidate.nativeKey);
    this.candidates.delete(candidate.nativeKey);
    if (request) this.notifications.capture(() => this.registry.close(request.id, reason));
  }
  render(frame: QuestionFrame): void {
    this.notifications.run(() => this.renderCandidates(frame));
  }
  private renderCandidates(frame: QuestionFrame): void {
    this.held = questionFrameHoldsInput(frame);
    const panels = [...this.candidates.values()]
      .filter((candidate) => candidate.pendingHooks === 0)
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
      if (candidate.publishable && screen?.kind === "question") this.publish(candidate);
    }
  }
  get hasHookHold(): boolean {
    for (const candidate of this.candidates.values()) if (candidate.publishable) return true;
    return false;
  }
  private publish(candidate: Candidate): void {
    if (!this.registry.find(candidate.nativeKey))
      this.notifications.capture(() =>
        this.registry.publish(candidate.nativeKey, "blocking", candidate.questions),
      );
  }
  get hasCandidates(): boolean {
    return this.candidates.size > 0;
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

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
  candidatePanel,
  composerClosesCandidate,
  isLiveEmptyComposer,
} from "./candidate.ts";
import type { QuestionHookBinding } from "./hook-binding.ts";
import { completedQuestion, dismissedQuestion } from "./hook-evidence.ts";
import { ClaudeQuestionHooks } from "./hook-store.ts";
import { questionFrameHoldsInput } from "./screen.ts";
import { closingFromStop } from "./stop-closure.ts";
import type { QuestionTurnSource } from "./turn-end.ts";

export class ClaudeQuestionAdapter implements QuestionAdapter {
  private readonly notifications = new QuestionNotificationErrors();
  readonly hooks: ClaudeQuestionHooks;
  private held = false;
  private lastNativeQuestions: readonly QuestionDefinition[] | undefined;
  private readonly registry: QuestionRegistry;
  constructor(registry: QuestionRegistry, source?: QuestionTurnSource, onOverflow?: () => void) {
    this.registry = registry;
    this.hooks = new ClaudeQuestionHooks(registry, this.notifications, onOverflow, source);
  }
  observe(event: ElwoodActivityEvent): boolean {
    return this.notifications.run(() => this.observeHook(event));
  }
  private observeHook(event: ElwoodActivityEvent): boolean {
    if (event.source !== "hook") {
      const candidate = dismissedQuestion(this.hooks.toolIndex, event);
      if (!candidate) return false;
      this.close(candidate, "cancelled");
      return true;
    }
    if (event.kind !== "hook") return false;
    if (event.hookEventName === "SessionEnd") {
      const changed = this.blocksInput() || this.registry.hasPending();
      this.hooks.reset();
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
      const match = completedQuestion(this.hooks.candidates, hook, questions, this.hooks.toolIndex);
      if (!match) return false;
      this.close(match, claudeCloseReason(hookEventName, hook, match.expectedAnswers));
      return true;
    }
    if (hookEventName !== "PreToolUse" && hookEventName !== "PermissionRequest") return false;
    return this.beginHook(event.raw).created !== undefined;
  }
  beginHook(raw: unknown, register?: (binding: QuestionHookBinding) => void): QuestionHookBinding {
    return this.hooks.beginHook(raw, this.lastNativeQuestions, register);
  }
  get turns() {
    return this.hooks.turns;
  }
  captureTurnEnd(promptId: string | undefined) {
    return this.turns.capture(this.hooks.candidates, promptId, (candidate) =>
      this.close(candidate, "unavailable"),
    );
  }
  get hasCandidates(): boolean {
    return [...this.hooks.candidates.values()].some((candidate) => !closingFromStop.has(candidate));
  }
  expireIdleQuestions(stillCurrent: () => boolean): void {
    this.notifications.run(() => {
      for (const candidate of [...this.hooks.candidates.values()]) {
        // A close observer can synchronously replace a candidate or renew its hook.
        if (!stillCurrent()) return;
        if (
          closingFromStop.has(candidate) ||
          this.hooks.candidates.get(candidate.nativeKey) !== candidate
        )
          continue;
        this.close(candidate, "expired");
      }
    });
  }
  private close(candidate: Candidate, reason: QuestionCloseReason | "expired"): void {
    const request = this.registry.find(candidate.nativeKey);
    this.hooks.remove(candidate);
    if (request)
      this.notifications.capture(() =>
        reason === "expired"
          ? this.registry.closeForElwood(request.id, "unavailable")
          : this.registry.close(request.id, reason),
      );
  }
  render(frame: QuestionFrame): void {
    this.notifications.run(() => this.renderCandidates(frame));
  }
  private renderCandidates(frame: QuestionFrame): void {
    this.held = questionFrameHoldsInput(frame);
    const hasLiveEmptyComposer = isLiveEmptyComposer(frame);
    if (this.hooks.overflowed && hasLiveEmptyComposer) this.hooks.reset();
    const panels = [...this.hooks.candidates.values()].map((candidate) =>
      candidatePanel(frame, candidate, this.held),
    );
    const matching = panels.filter((panel) => panel.matchesNativePanel);
    if (matching.length > 1) {
      // The UI has no native ID: ambiguity cannot grant or retain answer authority.
      for (const { candidate } of matching) this.retireVisible(candidate);
      return;
    }
    for (const { candidate, screen, matchesNativePanel } of panels) {
      if (
        candidate.pendingHooks ||
        closingFromStop.has(candidate) ||
        this.hooks.candidates.get(candidate.nativeKey) !== candidate
      )
        continue;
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
  private retireVisible(candidate: Candidate): void {
    if (this.hooks.candidates.get(candidate.nativeKey) !== candidate) return;
    const request = this.registry.find(candidate.nativeKey);
    if (request) this.notifications.capture(() => this.registry.retireUnconfirmed(request.id));
  }
  blocksInput(): boolean {
    return Boolean(this.hooks.overflowed || this.hooks.candidates.size || this.held);
  }
  answer(
    request: ElwoodQuestionRequest,
    answers: readonly ValidatedQuestionAnswer[],
    io: QuestionIo,
  ): Promise<void> {
    return answerCandidate(this.hooks.candidates, this.registry, request, answers, io);
  }
}

/** Correlate Claude hooks with native questionnaire ownership (PRD §5.10, §6.1; C-QUESTION-03). */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import type { QuestionAdapter, QuestionFrame, QuestionIo } from "../../core/questions/adapter.ts";
import { QuestionNotificationErrors } from "../../core/questions/notification-errors.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type { ElwoodQuestionRequest, QuestionCloseReason } from "../../core/questions/types.ts";
import type { ValidatedQuestionAnswer } from "../../core/questions/validate.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { isQuestions } from "../validate/tool-values.ts";
import { claudeCloseReason } from "./acceptance.ts";
import { answerCandidate } from "./answer-candidate.ts";
import { type Candidate, isLiveEmptyComposer } from "./candidate.ts";
import type { QuestionHookBinding } from "./hook-binding.ts";
import { completedQuestion, dismissedQuestion } from "./hook-evidence.ts";
import { ClaudeQuestionHooks } from "./hook-store.ts";
import { closingFromStop } from "./stop-closure.ts";
import type { QuestionTurnSource } from "./turn-end.ts";

export class ClaudeQuestionAdapter implements QuestionAdapter {
  private readonly notifications = new QuestionNotificationErrors();
  readonly hooks: ClaudeQuestionHooks;
  private readonly registry: QuestionRegistry;
  constructor(
    registry: QuestionRegistry,
    source?: QuestionTurnSource,
    onOverflow?: () => void,
    terminal?: ElwoodTerminal,
  ) {
    this.registry = registry;
    this.hooks = new ClaudeQuestionHooks(
      registry,
      this.notifications,
      onOverflow,
      source,
      terminal,
    );
  }
  observe(event: ElwoodActivityEvent, onNonSuccessClose?: (candidate: Candidate) => void): boolean {
    return this.notifications.run(() => this.observeHook(event, onNonSuccessClose));
  }
  private observeHook(
    event: ElwoodActivityEvent,
    onNonSuccessClose?: (candidate: Candidate) => void,
  ): boolean {
    if (event.source !== "hook") {
      const candidate = dismissedQuestion(this.hooks.toolIndex, event);
      if (!candidate) return false;
      onNonSuccessClose?.(candidate);
      this.close(candidate, "cancelled");
      return true;
    }
    if (event.kind !== "hook") return false;
    if (event.hookEventName === "SessionEnd") {
      const changed = this.blocksInput() || this.registry.hasPending();
      this.hooks.reset();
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
      const reason = claudeCloseReason(hookEventName, hook, match.expectedAnswers);
      if (hookEventName !== "PostToolUse") onNonSuccessClose?.(match);
      this.close(match, reason);
      return true;
    }
    if (hookEventName !== "PreToolUse" && hookEventName !== "PermissionRequest") return false;
    return this.beginHook(event.raw).created !== undefined;
  }
  beginHook(raw: unknown, register?: (binding: QuestionHookBinding) => void): QuestionHookBinding {
    return this.hooks.beginHook(raw, this.hooks.panels.lastNativeQuestions, register);
  }
  get hasHookHold(): boolean {
    if (this.hooks.overflowed) return true;
    for (const candidate of this.hooks.candidates.values()) if (candidate.publishable) return true;
    return false;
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
    if (this.hooks.overflowed && isLiveEmptyComposer(frame)) this.hooks.reset();
    this.hooks.panels.render(
      frame,
      this.hooks.candidates,
      this.registry,
      this.notifications,
      (candidate) => this.close(candidate, "unavailable"),
    );
  }
  blocksInput(): boolean {
    return Boolean(this.hooks.overflowed || this.hooks.candidates.size || this.hooks.panels.held);
  }
  answer(
    request: ElwoodQuestionRequest,
    answers: readonly ValidatedQuestionAnswer[],
    io: QuestionIo,
  ): Promise<void> {
    return answerCandidate(
      this.hooks.candidates,
      this.registry,
      this.hooks.panels,
      request,
      answers,
      io,
    );
  }
}

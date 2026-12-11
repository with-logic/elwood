/** Correlate Claude hooks with native questionnaire ownership (PRD §5.10, §6.1; C-QUESTION-03). */
import { randomUUID } from "node:crypto";
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import type { QuestionAdapter, QuestionFrame, QuestionIo } from "../../core/questions/adapter.ts";
import { QuestionNotificationErrors } from "../../core/questions/notification-errors.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type { ElwoodQuestionRequest, QuestionCloseReason } from "../../core/questions/types.ts";
import type { ValidatedQuestionAnswer } from "../../core/questions/validate.ts";
import type { ClaudeHookResult } from "../hooks/index.ts";
import { claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import { isQuestions } from "../validate/tool-values.ts";
import { claudeCloseReason } from "./acceptance.ts";
import { answerCandidate } from "./answer-candidate.ts";
import { type Candidate, createCandidate } from "./candidate.ts";
import { bindQuestionHook, type QuestionHookBinding, settleQuestionHook } from "./hook-binding.ts";
import {
  completedQuestion,
  isFailedTranscriptToolResult,
  questionForResult,
} from "./hook-evidence.ts";
import { ClaudeQuestionPanels } from "./panels.ts";
export class ClaudeQuestionAdapter implements QuestionAdapter {
  private readonly notifications = new QuestionNotificationErrors();
  private readonly candidates = new Map<string, Candidate>();
  private readonly panels = new ClaudeQuestionPanels();
  private readonly activePrompt: (() => string | undefined) | undefined;
  private readonly registry: QuestionRegistry;
  constructor(registry: QuestionRegistry, activePrompt?: () => string | undefined) {
    this.activePrompt = activePrompt;
    this.registry = registry;
  }
  observe(event: ElwoodActivityEvent, onCancelled?: () => void): boolean {
    return this.notifications.run(() => this.observeActivity(event, onCancelled));
  }
  private observeActivity(event: ElwoodActivityEvent, onCancelled?: () => void): boolean {
    if (event.source !== "hook") {
      if (event.source !== "transcript" || event.kind !== "tool_result" || !event.toolUseId)
        return false;
      const candidate = questionForResult(this.candidates, event.toolUseId, event.turnId);
      if (!(candidate && isFailedTranscriptToolResult(event))) return false;
      onCancelled?.();
      this.close(candidate, "cancelled");
      return true;
    }
    if (event.kind === "hook" && event.hookEventName === "SessionEnd") {
      const changed = Boolean(
        this.candidates.size || this.panels.held || this.registry.hasPending(),
      );
      this.candidates.clear();
      this.panels.held = false;
      this.notifications.capture(() => this.registry.clear("unavailable"));
      return changed;
    }
    if (event.kind === "turn_failure") {
      for (const candidate of this.candidates.values())
        if (event.turnId === undefined || event.turnId === candidate.promptId)
          this.close(candidate, "unavailable");
      return true;
    }
    return event.kind === "hook" && this.observeToolHook(record(event.raw), onCancelled);
  }
  private observeToolHook(
    hook: Readonly<Record<string, unknown>>,
    onCancelled?: () => void,
  ): boolean {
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
      const reason = claudeCloseReason(hookEventName, hook, candidate.expectedAnswers);
      if (reason === "cancelled") onCancelled?.();
      this.close(candidate, reason);
      return true;
    }
    if (hookEventName !== "PreToolUse" && hookEventName !== "PermissionRequest") return false;
    return this.bind(hook).created;
  }
  private bind(raw: unknown): QuestionHookBinding {
    return bindQuestionHook(this.candidates, raw, this.activePrompt?.(), (key, questions, prompt) =>
      this.replaceCandidate(key, questions, prompt),
    );
  }
  private replaceCandidate(
    key: string,
    questions: AskUserQuestionInput["questions"],
    promptId: string | undefined,
  ): Candidate | undefined {
    const occupant = this.candidates.get(key);
    const nativeKey =
      occupant && !claudePromptIdsCompatible(occupant.promptId, promptId) ? randomUUID() : key;
    const existing = this.candidates.get(nativeKey);
    // Metadata mirrors cannot release an uncertain native answer reservation.
    if (existing && (existing.expectedAnswers !== undefined || this.registry.isRetired(nativeKey)))
      return undefined;
    const previous = this.registry.find(nativeKey);
    const last = this.panels.lastNativeQuestions;
    const candidate = createCandidate(nativeKey, questions, last, promptId);
    this.candidates.set(nativeKey, candidate);
    if (previous)
      this.notifications.capture(() => this.registry.closeForElwood(previous.id, "unavailable"));
    return candidate;
  }
  /** Capture identity before the Stop handler awaits the caller. An ensuing tool call may reuse its metadata. */
  captureStop(
    promptId: string | undefined,
    reason: "cancelled" | "unavailable" = "unavailable",
  ): () => void {
    const held = [...this.candidates.values()].filter(
      (candidate) => promptId === undefined || promptId === candidate.promptId,
    );
    return () =>
      this.notifications.run(() => {
        for (const candidate of held)
          if (this.candidates.get(candidate.nativeKey) === candidate) this.close(candidate, reason);
      });
  }
  expireIdleQuestions(): void {
    this.notifications.run(() => {
      for (const candidate of [...this.candidates.values()]) {
        if (this.candidates.get(candidate.nativeKey) !== candidate) continue;
        this.close(candidate, "expired");
      }
    });
  }
  beginHook(raw: unknown): QuestionHookBinding {
    const binding = this.notifications.run(() => this.bind(raw));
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
  private close(candidate: Candidate, reason: QuestionCloseReason | "expired"): void {
    const request = this.registry.find(candidate.nativeKey);
    this.candidates.delete(candidate.nativeKey);
    if (request)
      this.notifications.capture(() =>
        reason === "expired"
          ? this.registry.closeForElwood(request.id, "unavailable")
          : this.registry.close(request.id, reason),
      );
  }
  render(frame: QuestionFrame): void {
    this.notifications.run(() =>
      this.panels.render(
        frame,
        this.candidates,
        this.registry,
        this.notifications,
        (c) => this.close(c, "unavailable"),
        (c) => this.publish(c),
      ),
    );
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
    return this.hasCandidates || this.panels.held;
  }
  answer(
    request: ElwoodQuestionRequest,
    answers: readonly ValidatedQuestionAnswer[],
    io: QuestionIo,
  ) {
    return answerCandidate(this.candidates, this.registry, request, answers, io);
  }
}

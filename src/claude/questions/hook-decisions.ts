/** Defer public question authority until exact caller hook decisions resolve (PRD §6). */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import type { QuestionAdapter, QuestionFrame, QuestionIo } from "../../core/questions/adapter.ts";
import type { ElwoodQuestionRequest } from "../../core/questions/types.ts";
import type { ValidatedQuestionAnswer } from "../../core/questions/validate.ts";
import type { ClaudeHookResult } from "../hooks/index.ts";
import type { QuestionHookBinding } from "./hook-binding.ts";
import type { ClaudeQuestionIdleRecovery } from "./idle-recovery.ts";
import type { ClaudeQuestionAdapter } from "./index.ts";

export type QuestionHoldChange = (
  held: boolean,
  ended?: "dismissed" | "failed" | "expired" | "composer",
) => void;

export class ClaudeQuestionHookGate implements QuestionAdapter {
  private readonly pending = new Map<unknown, QuestionHookBinding>();
  private readonly adapter: ClaudeQuestionAdapter;
  private readonly holdChanged: QuestionHoldChange;
  private readonly recovery: ClaudeQuestionIdleRecovery | undefined;
  private readonly observeFrame: (() => void) | undefined;
  constructor(
    adapter: ClaudeQuestionAdapter,
    holdChanged: QuestionHoldChange = () => undefined,
    recovery?: ClaudeQuestionIdleRecovery,
    observeFrame?: () => void,
  ) {
    this.recovery = recovery;
    this.observeFrame = observeFrame;
    this.holdChanged = holdChanged;
    this.adapter = adapter;
  }

  get hasHookHold(): boolean {
    return this.adapter.hasHookHold;
  }
  observe(event: ElwoodActivityEvent): boolean {
    const ended =
      event.kind === "tool_result"
        ? "dismissed"
        : event.kind === "turn_failure"
          ? "failed"
          : undefined;
    return this.trackHold(() => this.observeHook(event), ended);
  }
  private trackHold<T>(
    operation: () => T,
    ended?: "dismissed" | "failed" | "expired" | "composer",
  ): T {
    const before = this.hasHookHold;
    try {
      return operation();
    } finally {
      if (before !== this.hasHookHold) this.holdChanged(this.hasHookHold, ended);
    }
  }
  private observeHook(event: ElwoodActivityEvent): boolean {
    const hook = record(event.raw);
    const isQuestionRequestHook =
      event.source === "hook" &&
      event.kind === "hook" &&
      hook["tool_name"] === "AskUserQuestion" &&
      (hook["hook_event_name"] === "PreToolUse" || hook["hook_event_name"] === "PermissionRequest");
    if (isQuestionRequestHook) {
      this.recovery?.cancel();
      this.adapter.observe(event);
      this.pending.set(event.raw, this.adapter.bindHook(event.raw));
      return false;
    }
    if (event.kind === "hook" && event.hookEventName === "SessionEnd") this.pending.clear();
    return this.adapter.observe(event);
  }

  /** Use the exact frozen original hook passed to onHookOutcome, never a clone or activity wrapper. */
  resolveHookResult(originalHookEvent: unknown, hookResult: ClaudeHookResult): void {
    const pending = this.pending.get(originalHookEvent);
    if (!pending) return;
    this.pending.delete(originalHookEvent);
    this.trackHold(() => this.adapter.settleHook(pending, hookResult));
    this.refreshRecovery();
  }

  captureStop(promptId: string | undefined): () => void {
    const finish = this.adapter.captureStop(promptId);
    return () => {
      this.trackHold(finish);
      this.refreshRecovery();
    };
  }
  private refreshRecovery(): void {
    this.recovery?.refresh(this.pending.size === 0 && this.adapter.hasCandidates);
  }
  expireIdleQuestions(): void {
    this.trackHold(this.adapter.captureStop(undefined), "expired");
  }
  render(frame: QuestionFrame): void {
    this.trackHold(() => this.adapter.render(frame), "composer");
    this.observeFrame?.();
    this.refreshRecovery();
  }
  blocksInput(): boolean {
    return this.adapter.blocksInput();
  }
  answer(
    request: ElwoodQuestionRequest,
    answers: readonly ValidatedQuestionAnswer[],
    io: QuestionIo,
  ) {
    return this.adapter.answer(request, answers, io);
  }
}

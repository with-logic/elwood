/** Defer public question authority until exact caller hook decisions resolve (PRD §6). */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import { runEach } from "../../core/contained.ts";
import type { QuestionAdapter, QuestionFrame, QuestionIo } from "../../core/questions/adapter.ts";
import type { ElwoodQuestionRequest } from "../../core/questions/types.ts";
import type { ValidatedQuestionAnswer } from "../../core/questions/validate.ts";
import type { ClaudeHookResult } from "../hooks/index.ts";
import type { QuestionHookBinding } from "./hook-binding.ts";
import type { ClaudeQuestionIdleRecovery } from "./idle-recovery.ts";
import type { ClaudeQuestionAdapter } from "./index.ts";

type QuestionHoldEnd = "dismissed" | "failed" | "expired" | "composer";
export type QuestionHoldChange = (held: boolean, ended?: QuestionHoldEnd) => void;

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
    return this.trackHold(
      (cancelled) => this.observeActivity(event, cancelled),
      event.kind === "turn_failure" ? "failed" : undefined,
    );
  }
  private trackHold<T>(operation: (onCancelled: () => void) => T, endReason?: QuestionHoldEnd): T {
    let ended = endReason;
    const heldBefore = this.hasHookHold;
    const hadCandidates = this.adapter.hasCandidates;
    try {
      return operation(() => {
        ended = "dismissed";
      });
    } finally {
      // A withdrawn request still holds input until its native candidate settles.
      const endedLastCandidate =
        (ended === "dismissed" || ended === "failed") &&
        hadCandidates &&
        !this.adapter.hasCandidates;
      if (heldBefore !== this.hasHookHold || endedLastCandidate)
        this.holdChanged(this.hasHookHold, ended);
    }
  }
  private observeActivity(event: ElwoodActivityEvent, onCancelled: () => void): boolean {
    const hook = record(event.raw);
    const isQuestionRequestHook =
      event.source === "hook" &&
      event.kind === "hook" &&
      hook["tool_name"] === "AskUserQuestion" &&
      (hook["hook_event_name"] === "PreToolUse" || hook["hook_event_name"] === "PermissionRequest");
    if (isQuestionRequestHook) {
      this.recovery?.cancel();
      return this.adapter.beginHook(event.raw, (binding) => this.pending.set(event.raw, binding))
        .created;
    }
    if (event.kind === "hook" && event.hookEventName === "SessionEnd") this.pending.clear();
    return this.adapter.observe(event, onCancelled);
  }

  /** Use the exact frozen original hook passed to onHookOutcome, never a clone or activity wrapper. */
  resolveHookResult(originalHookEvent: unknown, hookResult: ClaudeHookResult): void {
    const pending = this.pending.get(originalHookEvent);
    if (!pending) return;
    this.pending.delete(originalHookEvent);
    runEach(
      () => this.trackHold(() => this.adapter.settleHook(pending, hookResult)),
      () => this.refreshRecovery(),
    );
  }

  captureStop(promptId: string | undefined): () => void {
    const finish = this.adapter.captureStop(promptId);
    return () =>
      runEach(
        () => this.trackHold(finish),
        () => this.refreshRecovery(),
      );
  }
  private refreshRecovery(): void {
    this.recovery?.refresh(this.pending.size === 0 && this.adapter.hasCandidates);
  }
  expireIdleQuestions(onExpired: () => void): void {
    if (this.pending.size > 0 || !this.adapter.hasCandidates) return;
    runEach(
      () => this.adapter.expireIdleQuestions(),
      () => {
        if (!this.adapter.hasCandidates) this.holdChanged(false, "expired");
      },
      onExpired,
    );
  }
  interrupt(): void {
    runEach(
      () => this.trackHold(this.adapter.captureStop(undefined, "cancelled"), "dismissed"),
      () => this.refreshRecovery(),
    );
  }
  render(frame: QuestionFrame): void {
    runEach(
      () => this.trackHold(() => this.adapter.render(frame), "composer"),
      () => this.observeFrame?.(),
      () => this.refreshRecovery(),
    );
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

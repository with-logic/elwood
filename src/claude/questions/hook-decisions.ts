/** Defer public question authority until exact caller hook decisions resolve (PRD §6). */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import { runEach } from "../../core/contained.ts";
import type { QuestionAdapter, QuestionFrame, QuestionIo } from "../../core/questions/adapter.ts";
import type { ElwoodQuestionRequest } from "../../core/questions/types.ts";
import type { ValidatedQuestionAnswer } from "../../core/questions/validate.ts";
import type { ClaudeHookResult } from "../hooks/index.ts";
import { isUnblockedStopResult } from "./hook-evidence.ts";
import type { ClaudeQuestionAdapter } from "./index.ts";

type QuestionIdleRecovery = {
  invalidate(): void;
  refresh(eligible: boolean): void;
};

export class ClaudeQuestionHookGate implements QuestionAdapter {
  private readonly pending = new Map<unknown, ElwoodActivityEvent>();
  private readonly adapter: ClaudeQuestionAdapter;
  private requestGeneration = 0;
  private readonly recovery: QuestionIdleRecovery | undefined;
  constructor(adapter: ClaudeQuestionAdapter, recovery?: QuestionIdleRecovery) {
    this.recovery = recovery;
    this.adapter = adapter;
  }

  observe(event: ElwoodActivityEvent): boolean {
    const hook = record(event.raw);
    const isQuestionRequestHook =
      event.source === "hook" &&
      event.kind === "hook" &&
      hook["tool_name"] === "AskUserQuestion" &&
      (hook["hook_event_name"] === "PreToolUse" || hook["hook_event_name"] === "PermissionRequest");
    if (isQuestionRequestHook) {
      this.requestGeneration++;
      this.recovery?.invalidate();
      this.pending.set(event.raw, event);
      this.adapter.observe(event);
      return false;
    }
    if (isUnblockedStopResult(event)) this.pending.clear();
    return this.adapter.observe(event);
  }

  /** Use the exact frozen original hook passed to onHookOutcome, never a clone or activity wrapper. */
  resolveHookResult(originalHookEvent: unknown, hookResult: ClaudeHookResult): void {
    const pending = this.pending.get(originalHookEvent);
    if (!pending) return;
    this.pending.delete(originalHookEvent);
    runEach(
      () => {
        const decision = record(hookResult);
        const answered =
          Object.keys(record(record(decision["updatedInput"])["answers"])).length > 0;
        const denied = decision["permissionDecision"] === "deny" || decision["behavior"] === "deny";
        if (answered || denied) this.adapter.withdraw(pending);
      },
      () => this.refreshRecovery(),
    );
    // The CLI cannot paint the resulting panel until the hook response returns.
    // Only the next completed native frame may publish the resolved candidate.
  }

  private refreshRecovery(): void {
    this.recovery?.refresh(this.pending.size === 0 && this.adapter.hasCandidates);
  }
  expireIdleQuestions(onExpired: () => void, stillIdle: () => boolean): void {
    if (this.pending.size > 0 || !this.adapter.hasCandidates) return;
    const generation = this.requestGeneration;
    runEach(
      () =>
        this.adapter.expireIdleQuestions(
          () => generation === this.requestGeneration && stillIdle(),
        ),
      onExpired,
    );
  }
  render(frame: QuestionFrame): void {
    runEach(
      () => this.adapter.render(frame, this.pending.values()),
      () => this.refreshRecovery(),
    );
  }
  blocksInput(): boolean {
    return this.pending.size > 0 || this.adapter.blocksInput();
  }
  answer(
    request: ElwoodQuestionRequest,
    answers: readonly ValidatedQuestionAnswer[],
    io: QuestionIo,
  ) {
    return this.adapter.answer(request, answers, io);
  }
}

/** Defer public question authority until exact caller hook decisions resolve (PRD §6). */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import { runEach } from "../../core/contained.ts";
import type { QuestionAdapter, QuestionFrame, QuestionIo } from "../../core/questions/adapter.ts";
import type { ElwoodQuestionRequest } from "../../core/questions/types.ts";
import type { ValidatedQuestionAnswer } from "../../core/questions/validate.ts";
import type { ClaudeHookResult } from "../hooks/index.ts";
import type { Candidate } from "./candidate.ts";
import type { ClaudeQuestionAdapter } from "./index.ts";

type QuestionIdleRecovery = {
  invalidate(): void;
  refresh(eligible: boolean): void;
};

export class ClaudeQuestionHookGate implements QuestionAdapter {
  private readonly pending = new Map<unknown, Candidate[]>();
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
      const owners: Candidate[] = [];
      this.pending.set(event.raw, owners);
      this.adapter.observe(event, (candidate) => owners.push(candidate));
      return false;
    }
    if (event.source === "hook" && event.kind === "hook" && event.hookEventName === "SessionEnd")
      this.pending.clear();
    return this.adapter.observe(event);
  }

  captureTurnEnd(promptId: string | undefined) {
    const ending = this.adapter.captureTurnEnd(promptId);
    return { ...ending, finish: () => runEach(ending.finish, () => this.refreshRecovery()) };
  }
  /** A tool result or a turn ending can retire the owner while its caller is still deciding. */
  private livePending(): ReadonlyMap<unknown, Candidate[]> {
    for (const [raw, owners] of this.pending) {
      if (owners.length > 0 && !owners.some((owner) => this.adapter.isLive(owner)))
        this.pending.delete(raw);
    }
    return this.pending;
  }
  /** Use the exact frozen original hook passed to onHookOutcome, never a clone or activity wrapper. */
  resolveHookResult(originalHookEvent: unknown, hookResult: ClaudeHookResult): void {
    const owners = this.pending.get(originalHookEvent);
    this.pending.delete(originalHookEvent);
    if (!owners) return;
    runEach(
      () => {
        const decision = record(hookResult);
        const answered =
          Object.keys(record(record(decision["updatedInput"])["answers"])).length > 0;
        const denied = decision["permissionDecision"] === "deny" || decision["behavior"] === "deny";
        if (answered || denied) this.adapter.withdraw(owners);
      },
      () => this.refreshRecovery(),
    );
    // The CLI cannot paint the resulting panel until the hook response returns.
    // Only the next completed native frame may publish the resolved candidate.
  }

  private refreshRecovery(): void {
    this.recovery?.refresh(this.livePending().size === 0 && this.adapter.hasCandidates);
  }
  expireIdleQuestions(onExpired: () => void, stillIdle: () => boolean): void {
    if (this.livePending().size > 0 || !this.adapter.hasCandidates) return;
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
      () => this.adapter.render(frame, new Set([...this.livePending().values()].flat())),
      () => this.refreshRecovery(),
    );
  }
  blocksInput(): boolean {
    return this.adapter.blocksInput() || this.livePending().size > 0;
  }
  answer(
    request: ElwoodQuestionRequest,
    answers: readonly ValidatedQuestionAnswer[],
    io: QuestionIo,
  ) {
    return this.adapter.answer(request, answers, io);
  }
}

/** Defer public question authority until exact caller hook decisions resolve (PRD §6). */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import { runEach } from "../../core/contained.ts";
import type { QuestionAdapter, QuestionFrame, QuestionIo } from "../../core/questions/adapter.ts";
import type { ElwoodQuestionRequest } from "../../core/questions/types.ts";
import type { ValidatedQuestionAnswer } from "../../core/questions/validate.ts";
import type { ClaudeHookEvent, ClaudeHookResult } from "../hooks/index.ts";
import type { ClaudeQuestionAdapter } from "./index.ts";
import { PendingQuestionHooks } from "./pending-hooks.ts";

export type QuestionHookSettlement = (result: ClaudeHookResult) => void;
export type RegisterQuestionHookSettlement = (settle: QuestionHookSettlement) => void;
export type PublishQuestionHook = (
  event: ClaudeHookEvent,
  register: RegisterQuestionHookSettlement,
  publish: () => void,
) => void;

/** Retain one settlement on the bridge invocation that publishes the native activity. */
export function captureQuestionHook(event: ClaudeHookEvent, withInvocation?: PublishQuestionHook) {
  let settle: QuestionHookSettlement | undefined;
  return {
    publish(publish: () => void): void {
      if (withInvocation) {
        withInvocation(
          event,
          (callback) => {
            settle = callback;
          },
          publish,
        );
      } else publish();
    },
    settle: (result: ClaudeHookResult) => settle?.(result),
  };
}

function isQuestionRequestHook(hook: Readonly<Record<string, unknown>>): boolean {
  return (
    hook["tool_name"] === "AskUserQuestion" &&
    (hook["hook_event_name"] === "PreToolUse" || hook["hook_event_name"] === "PermissionRequest")
  );
}

type QuestionIdleRecovery = {
  invalidate(): void;
  refresh(eligible: boolean): void;
};

export class ClaudeQuestionHookGate implements QuestionAdapter {
  private invocation:
    | { readonly hook: object; register: RegisterQuestionHookSettlement | undefined }
    | undefined;
  private readonly pending = new PendingQuestionHooks();
  private requestGeneration = 0;
  private readonly adapter: ClaudeQuestionAdapter;
  private readonly recovery: QuestionIdleRecovery | undefined;
  constructor(adapter: ClaudeQuestionAdapter, recovery?: QuestionIdleRecovery) {
    this.recovery = recovery;
    this.adapter = adapter;
  }

  /** Connect synchronous activity discovery to the bridge invocation that publishes it. */
  withInvocation<T>(raw: unknown, register: RegisterQuestionHookSettlement, publish: () => T): T {
    const hook = record(raw);
    if (!isQuestionRequestHook(hook)) return publish();
    const previous = this.invocation;
    this.invocation = { hook, register };
    try {
      return publish();
    } finally {
      this.invocation = previous;
    }
  }

  observe(event: ElwoodActivityEvent): boolean {
    const hook = record(event.raw);
    if (event.source === "hook" && event.kind === "hook" && isQuestionRequestHook(hook)) {
      const invocation = this.invocation;
      if (invocation?.hook === hook && invocation.register) {
        const { register } = invocation;
        invocation.register = undefined;
        this.beginHook(hook, register);
      }
      return false;
    }
    if (event.source === "hook" && event.kind === "hook" && event.hookEventName === "SessionEnd") {
      this.pending.clear();
      this.invalidateRecovery();
    }
    return this.adapter.observe(event);
  }

  captureTurnEnd(promptId: string | undefined) {
    const ending = this.adapter.captureTurnEnd(promptId);
    const holds = this.pending.capture(ending.owns, ending.ownsHookOwner);
    const clearOverflow = this.adapter.hooks.captureOverflow(ending.ownsHookOwner);
    return {
      ...ending,
      hasCandidates: ending.hasCandidates || this.pending.count > 0,
      isCurrent: () => ending.isCurrent() && holds.coversAll() && !this.adapter.hooks.overflowed,
      finish: () =>
        runEach(
          () => holds.finish((targets) => this.adapter.hooks.settleHook(targets, undefined)),
          clearOverflow,
          ending.finish,
          () => this.refreshRecovery(),
        ),
    };
  }

  private beginHook(hook: object, register: RegisterQuestionHookSettlement): void {
    const owner = this.adapter.turns.captureHookOwner(record(hook)["prompt_id"]);
    const call = this.pending.begin(owner);
    this.invalidateRecovery();
    const settle: QuestionHookSettlement = (result) => {
      if (!this.pending.active(call)) return;
      const targets = this.pending.settle(call);
      runEach(
        () => {
          if (targets)
            this.adapter.hooks.settleHook(targets, result, record(hook)["agent_id"] === undefined);
        },
        () => this.refreshRecovery(),
      );
      // Only the next completed native frame may publish the resolved candidate.
    };
    // Only the bridge invocation retains a settlement for hooks exceeding the metadata budget.
    register(settle);
    if (this.adapter.hooks.overflowed) {
      this.adapter.hooks.noteOverflowOwner(owner);
      return;
    }
    this.adapter.beginHook(hook, ({ targets }) => {
      if (!this.pending.active(call) || this.adapter.hooks.overflowed) return;
      if (!this.pending.bind(call, targets, owner)) this.adapter.hooks.overflow(owner);
    });
  }

  private invalidateRecovery(): void {
    this.requestGeneration++;
    this.recovery?.invalidate();
  }
  private get canExpire(): boolean {
    return this.pending.count === 0 && this.adapter.hasCandidates;
  }
  private refreshRecovery(): void {
    this.recovery?.refresh(this.canExpire);
  }
  expireIdleQuestions(onExpired: () => void, stillIdle: () => boolean): void {
    if (!this.canExpire) return;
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
      () => this.adapter.render(frame),
      () => this.refreshRecovery(),
    );
  }
  blocksInput(): boolean {
    return this.pending.count > 0 || this.adapter.blocksInput();
  }
  answer(
    request: ElwoodQuestionRequest,
    answers: readonly ValidatedQuestionAnswer[],
    io: QuestionIo,
  ) {
    return this.adapter.answer(request, answers, io);
  }
}

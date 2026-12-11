/** Defer public question authority until exact caller hook decisions resolve (PRD §6). */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import { runEach } from "../../core/contained.ts";
import type { QuestionAdapter, QuestionFrame, QuestionIo } from "../../core/questions/adapter.ts";
import type { ElwoodQuestionRequest } from "../../core/questions/types.ts";
import type { ValidatedQuestionAnswer } from "../../core/questions/validate.ts";
import { ClaudeQuestionHoldStatus, type QuestionHoldChanged } from "./hold-status.ts";

import {
  isQuestionRequestHook,
  type QuestionHookSettlement,
  type RegisterQuestionHookSettlement,
} from "./hook-invocation.ts";
import type { ClaudeQuestionAdapter } from "./index.ts";
import { PendingQuestionHooks } from "./pending-hooks.ts";

export type { QuestionHoldChanged, QuestionHoldEnd } from "./hold-status.ts";
export {
  captureQuestionHook,
  type PublishQuestionHook,
  type QuestionHookSettlement,
  type RegisterQuestionHookSettlement,
} from "./hook-invocation.ts";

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
  private readonly status: ClaudeQuestionHoldStatus;
  private readonly onFrame: (() => void) | undefined;
  constructor(
    adapter: ClaudeQuestionAdapter,
    recovery?: QuestionIdleRecovery,
    changed?: QuestionHoldChanged,
    onFrame?: () => void,
  ) {
    this.status = new ClaudeQuestionHoldStatus(
      () => this.hasHookHold,
      () => adapter.hooks.overflowed || adapter.hooks.candidates.size > 0,
      changed,
    );
    this.onFrame = onFrame;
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
    return this.status.observe(this.adapter, event, () => {
      this.pending.clear();
      this.invalidateRecovery();
    });
  }

  get hasHookHold(): boolean {
    return this.pending.count > 0 || this.adapter.hasHookHold;
  }
  captureTurnEnd(promptId: string | undefined, reason: "failed" | "turn_end" = "turn_end") {
    const ending = this.adapter.captureTurnEnd(promptId);
    const holds = this.pending.capture(ending.owns, ending.ownsHookOwner);
    const clearOverflow = this.adapter.hooks.captureOverflow(ending.ownsHookOwner);
    const isCurrent = () =>
      ending.isCurrent() && holds.coversAll() && !this.adapter.hooks.overflowed;
    return {
      ...ending,
      hasCandidates: ending.hasCandidates || this.pending.count > 0,
      isCurrent,
      finish: () =>
        this.status.track(
          () =>
            runEach(
              () => holds.finish((targets) => this.adapter.hooks.settleHook(targets, undefined)),
              clearOverflow,
              ending.finish,
              () => this.refreshRecovery(),
            ),
          () => ({ reason, current: isCurrent }),
        ),
    };
  }

  private beginHook(hook: object, register: RegisterQuestionHookSettlement): void {
    const permission = record(hook)["hook_event_name"] === "PermissionRequest";
    const owner = this.adapter.turns.captureHookOwner(record(hook)["prompt_id"]);
    const call = this.pending.begin(owner);
    this.invalidateRecovery();
    const settle: QuestionHookSettlement = (result) => {
      if (!this.pending.active(call)) return;
      runEach(
        () =>
          this.status.track(() => {
            const targets = this.pending.settle(call);
            if (targets) this.adapter.hooks.settleHook(targets, result, permission);
          }),
        () => this.refreshRecovery(),
      );
    };
    // Only the bridge invocation retains a settlement for hooks exceeding the metadata budget.
    register(settle);
    runEach(
      () => this.status.begin(),
      () => {
        if (!this.pending.active(call)) return;
        if (this.adapter.hooks.overflowed) {
          this.adapter.hooks.noteOverflowOwner(owner);
          return;
        }
        this.adapter.beginHook(hook, ({ targets }) => {
          if (!this.pending.active(call) || this.adapter.hooks.overflowed) return;
          if (!this.pending.bind(call, targets, owner)) this.adapter.hooks.overflow(owner);
        });
      },
    );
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
    this.status.track(
      () =>
        runEach(
          () =>
            this.adapter.expireIdleQuestions(
              () => generation === this.requestGeneration && stillIdle(),
            ),
          onExpired,
        ),
      () => ({ reason: "expired" }),
    );
  }
  render(frame: QuestionFrame): void {
    runEach(
      () =>
        this.status.track(
          () => this.adapter.render(frame),
          () => ({ reason: "composer" }),
        ),
      () => this.refreshRecovery(),
      () => this.onFrame?.(),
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

/** Defer public question authority until exact caller hook decisions resolve (PRD §6). */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { record } from "../../core/activity/meta.ts";
import { runEach } from "../../core/contained.ts";
import type { QuestionAdapter, QuestionFrame, QuestionIo } from "../../core/questions/adapter.ts";
import type { ElwoodQuestionRequest } from "../../core/questions/types.ts";
import type { ValidatedQuestionAnswer } from "../../core/questions/validate.ts";
import type { ClaudeHookResult } from "../hooks/index.ts";
import type { Candidate } from "./candidate.ts";
import type { QuestionHookBinding } from "./hook-binding.ts";
import type { ClaudeQuestionIdleRecovery } from "./idle-recovery.ts";
import type { ClaudeQuestionAdapter } from "./index.ts";

type QuestionHoldEnd = "dismissed" | "failed" | "expired" | "composer";
type QuestionHoldChange = (held: boolean, ended?: QuestionHoldEnd) => void;

/** A withdrawn request can retain a native candidate after its public hold cleared. */
export function questionHoldEndPolicy(reason: QuestionHoldEnd | undefined): {
  readonly notifyAfterWithdrawal: boolean;
  readonly readiness: "running" | "verify_idle" | "ready";
} {
  switch (reason) {
    case undefined:
      return { notifyAfterWithdrawal: false, readiness: "running" };
    case "failed":
      return { notifyAfterWithdrawal: true, readiness: "ready" };
    case "dismissed":
    case "expired":
      return { notifyAfterWithdrawal: true, readiness: "verify_idle" };
    case "composer":
      return { notifyAfterWithdrawal: false, readiness: "verify_idle" };
  }
}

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

  get hasCandidates(): boolean {
    return this.adapter.hasCandidates;
  }
  get hasHookHold(): boolean {
    return this.adapter.hasHookHold;
  }
  propagatesObservationError(event: ElwoodActivityEvent): boolean {
    return event.source === "transcript";
  }
  observe(event: ElwoodActivityEvent): boolean {
    return this.trackHold((cancelled) => this.observeActivity(event, cancelled));
  }
  private trackHold<T>(
    operation: (onCancelled: (candidate: Candidate) => void) => T,
    endReason?: QuestionHoldEnd,
    isCurrent?: () => boolean,
  ): T {
    let ownsEnding = isCurrent;
    let ended = endReason;
    const heldBefore = this.hasHookHold;
    const hadCandidates = this.adapter.hasCandidates;
    try {
      return operation((candidate) => {
        ownsEnding = () => this.adapter.turns.ownsCurrentTurn(candidate);
        ended = "dismissed";
      });
    } finally {
      const endedLastCandidate =
        hadCandidates &&
        !this.adapter.hasCandidates &&
        questionHoldEndPolicy(ended).notifyAfterWithdrawal;
      if (heldBefore !== this.hasHookHold || endedLastCandidate)
        this.holdChanged(
          this.hasHookHold,
          this.hasCandidates || ownsEnding?.() === false ? undefined : ended,
        );
    }
  }
  private observeActivity(
    event: ElwoodActivityEvent,
    onCancelled: (candidate: Candidate) => void,
  ): boolean {
    const hook = record(event.raw);
    const isQuestionRequestHook =
      event.source === "hook" &&
      event.kind === "hook" &&
      hook["tool_name"] === "AskUserQuestion" &&
      (hook["hook_event_name"] === "PreToolUse" || hook["hook_event_name"] === "PermissionRequest");
    if (isQuestionRequestHook) {
      this.recovery?.cancel();
      return this.adapter.beginHook(event.raw, (binding) => this.pending.set(event.raw, binding))
        .candidateCreated;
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

  captureTurnEnd(promptId: string | undefined, endReason?: "failed" | "dismissed") {
    const turn = this.adapter.captureTurnEnd(
      promptId,
      endReason === "dismissed" ? "cancelled" : "unavailable",
    );
    return {
      isCurrent: turn.isCurrent,
      finish: () =>
        runEach(
          () => this.trackHold(turn.finish, endReason, turn.isCurrent),
          () => this.refreshRecovery(),
        ),
    };
  }
  private refreshRecovery(): void {
    this.recovery?.refresh(this.pending.size === 0 && this.adapter.hasCandidates);
  }
  expireIdleQuestions(onExpired: () => void): void {
    if (this.pending.size > 0 || !this.adapter.hasCandidates) return;
    runEach(() => this.trackHold(() => this.adapter.expireIdleQuestions(), "expired"), onExpired);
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

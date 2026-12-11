/** Publish lifecycle edges for the native Claude question hold (PRD §5.10). */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import { runEach } from "../../core/contained.ts";
import type { Candidate } from "./candidate.ts";
import type { ClaudeQuestionAdapter } from "./index.ts";
import type { PendingQuestionHooks } from "./pending-hooks.ts";
import { closingFromStop } from "./stop-closure.ts";
import { belongsToCurrentTurn } from "./turn-capture.ts";

export type QuestionHoldEnd =
  | "non_success_close"
  | "expired"
  | "composer"
  | "turn_end"
  | "failed"
  | "session_end";
export type QuestionHoldChanged = (held: boolean, end?: QuestionHoldEnd) => void;

/** Which evidence can restore readiness once the native question hold ends. */
export function questionEndReadiness(
  end?: QuestionHoldEnd,
): "closed" | "verify_idle" | "ready" | "running" {
  switch (end) {
    case "session_end":
      return "closed";
    case "non_success_close":
    case "composer":
      return "verify_idle";
    case "failed":
      return "ready";
    case "expired":
    case "turn_end":
    case undefined:
      return "running";
  }
}

type Ending = { reason: QuestionHoldEnd; current?: () => boolean };
export class ClaudeQuestionHoldStatus {
  private held = false;
  private readonly closedDuringStop = new Set<Candidate>();
  private deferred: Ending | undefined;
  private readonly adapter: ClaudeQuestionAdapter;
  private readonly pending: PendingQuestionHooks;
  private readonly changed: QuestionHoldChanged | undefined;
  constructor(
    adapter: ClaudeQuestionAdapter,
    pending: PendingQuestionHooks,
    changed?: QuestionHoldChanged,
  ) {
    this.adapter = adapter;
    this.pending = pending;
    this.changed = changed;
  }

  /** A committed Stop keeps its dismissed requests held through its captured transcript EOF. */
  get waitingForStop(): boolean {
    for (const owner of this.closedDuringStop) {
      if (!closingFromStop.has(owner)) this.closedDuringStop.delete(owner);
    }
    return this.closedDuringStop.size > 0;
  }

  get hasHookHold(): boolean {
    return this.waitingForStop || this.pending.count > 0 || this.adapter.hasHookHold;
  }
  private hasQuestionState(): boolean {
    return this.adapter.hooks.overflowed || this.adapter.hooks.candidates.size > 0;
  }

  observe(event: ElwoodActivityEvent, clear: () => void): boolean {
    const sessionEnded =
      event.source === "hook" && event.kind === "hook" && event.hookEventName === "SessionEnd";
    let closedCandidate: Candidate | undefined;
    return this.track(
      () => {
        if (sessionEnded) {
          this.closedDuringStop.clear();
          clear();
        }
        return this.adapter.observe(event, (owner) => {
          if (closingFromStop.has(owner)) {
            if (this.held) this.closedDuringStop.add(owner);
          } else closedCandidate = owner;
        });
      },
      () => {
        if (sessionEnded) return { reason: "session_end" };
        const owner = closedCandidate;
        if (owner)
          return {
            reason: "non_success_close",
            current: () => belongsToCurrentTurn(owner, this.adapter.turns.activePromptId()),
          };
        return undefined;
      },
    );
  }

  captureTurnEnd(
    promptId: string | undefined,
    reason: "failed" | "turn_end",
    refreshRecovery: () => void,
  ) {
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
        this.track(
          () =>
            runEach(
              () =>
                holds.finish((targets) =>
                  this.adapter.hooks.settleHook(targets, undefined, "turn_end"),
                ),
              clearOverflow,
              ending.finish,
              refreshRecovery,
            ),
          () => ({ reason, current: isCurrent }),
        ),
    };
  }

  begin(): void {
    this.deferred = undefined;
    this.sync();
  }
  /** Compare question state across the operation and report a change in its input hold.
   * If the final question ends while another hook still holds input, retain its ending for release. */
  track<T>(operation: () => T, ending?: () => Ending | undefined): T {
    const hadQuestionState = this.hasQuestionState();
    try {
      return operation();
    } finally {
      const end = ending?.();
      const lastStateCleared = hadQuestionState && !this.hasQuestionState();
      // Dismissal, failure, or expiry still owns the ending after an earlier caller withdrawal.
      const notifyAfterWithdrawal =
        lastStateCleared &&
        end?.current?.() !== false &&
        (end?.reason === "non_success_close" ||
          end?.reason === "failed" ||
          end?.reason === "expired");
      if (lastStateCleared && end && this.hasHookHold) this.deferred = end;
      this.sync(end, notifyAfterWithdrawal);
    }
  }
  private sync(end?: Ending, notifyAfterWithdrawal = false): void {
    const held = this.hasHookHold;
    if (this.held === held && !(notifyAfterWithdrawal && !held)) return;
    this.held = held;
    const release = end ?? this.deferred;
    if (!held) this.deferred = undefined;
    const reason =
      !(held || this.hasQuestionState()) && release?.current?.() !== false
        ? release?.reason
        : undefined;
    this.changed?.(held, reason);
  }
}

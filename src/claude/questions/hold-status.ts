/** Publish lifecycle edges for the native Claude question hold (PRD §5.10). */
import type { ElwoodActivityEvent } from "../../core/activity/index.ts";
import type { Candidate } from "./candidate.ts";
import type { ClaudeQuestionAdapter } from "./index.ts";
import { belongsToCurrentTurn } from "./turn-capture.ts";

export type QuestionHoldEnd =
  | "dismissed"
  | "expired"
  | "composer"
  | "turn_end"
  | "failed"
  | "session_end";
export type QuestionHoldChanged = (held: boolean, end?: QuestionHoldEnd) => void;

type Ending = { reason: QuestionHoldEnd; current?: () => boolean };
export class ClaudeQuestionHoldStatus {
  private held = false;
  private deferred: Ending | undefined;
  private readonly hasHold: () => boolean;
  private readonly hasCandidate: () => boolean;
  private readonly changed: QuestionHoldChanged | undefined;
  constructor(hasHold: () => boolean, hasCandidate: () => boolean, changed?: QuestionHoldChanged) {
    this.hasHold = hasHold;
    this.hasCandidate = hasCandidate;
    this.changed = changed;
  }

  observe(adapter: ClaudeQuestionAdapter, event: ElwoodActivityEvent, clear: () => void): boolean {
    const sessionEnded =
      event.source === "hook" && event.kind === "hook" && event.hookEventName === "SessionEnd";
    let dismissed: Candidate | undefined;
    return this.track(
      () => {
        if (sessionEnded) clear();
        return adapter.observe(event, (owner) => {
          dismissed = owner;
        });
      },
      () => {
        if (sessionEnded) return { reason: "session_end" };
        const owner = dismissed;
        if (owner)
          return {
            reason: "dismissed",
            current: () => belongsToCurrentTurn(owner, adapter.turns.activePromptId()),
          };
        return undefined;
      },
    );
  }

  begin(): void {
    this.deferred = undefined;
    this.sync();
  }
  track<T>(operation: () => T, ending?: () => Ending | undefined): T {
    const hadCandidate = this.hasCandidate();
    try {
      return operation();
    } finally {
      const end = ending?.();
      const last = hadCandidate && !this.hasCandidate();
      // Dismissal or failure still owns the ending after an earlier caller withdrawal.
      const notifyAfterWithdrawal =
        last &&
        end?.current?.() !== false &&
        (end?.reason === "dismissed" || end?.reason === "failed" || end?.reason === "expired");
      if (last && end && this.hasHold()) this.deferred = end;
      this.sync(end, notifyAfterWithdrawal);
    }
  }
  private sync(end?: Ending, notifyAfterWithdrawal = false): void {
    const held = this.hasHold();
    if (this.held === held && !(notifyAfterWithdrawal && !held)) return;
    this.held = held;
    const release = end ?? this.deferred;
    if (!held) this.deferred = undefined;
    const reason =
      !(held || this.hasCandidate()) && release?.current?.() !== false
        ? release?.reason
        : undefined;
    this.changed?.(held, reason);
  }
}

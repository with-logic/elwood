/** Track recovery revocation independently of confirmation receipts (C-API-31/73). */
import type { PreparedPaste, RecoveryCheck } from "../../core/input/paste-guard.ts";

export class CodexRecoveryEvidence {
  private verifiedStarts = 0;
  private distinctStarts = 0;
  private idleRecoveryRevocations = 0;
  private queueRecoveryRevocations = 0;
  private queuedTurn: { id: string; ended: boolean; wake: () => void } | undefined;

  /** Revoke working Tab. A matching ID preserves the draft until its owning end is verified. */
  revokeUncheckedRecovery = (turnId?: string): void => {
    this.idleRecoveryRevocations++;
    this.queueRecoveryRevocations++;
    if (this.queuedTurn?.id !== turnId) this.queuedTurn = undefined;
  };

  noteQueuedDraftOwnerEnded = (turnId: string): void => {
    const turn = this.queuedTurn;
    if (turn?.id !== turnId) return;
    turn.ended = true;
    turn.wake();
  };

  rejectQueuedRetry = (turnId: string): void => {
    if (this.queuedTurn?.id === turnId) this.queuedTurn = undefined;
  };

  trackQueue(prepared: PreparedPaste, erase: () => void, activeTurn: () => string | undefined) {
    const queue = prepared.queue;
    if (!queue) return;
    queue.onErased = erase;
    const turnId = activeTurn();
    if (turnId === undefined || !prepared.attemptQueuedRecovery) return;
    const pending = queue.watchNativePending();
    const completion = Promise.withResolvers<void>();
    const turn = { id: turnId, ended: false, wake: completion.resolve };
    this.queuedTurn = turn;
    prepared.queuedDraftOwnerEnded = completion.promise;
    const retireDraft = prepared.finishQueuedDraft;
    prepared.finishQueuedDraft = () => {
      pending.stop();
      if (this.queuedTurn === turn) this.queuedTurn = undefined;
      retireDraft?.();
    };
    const generation = this.queueRecoveryRevocations;
    const activeWatch = () => this.queuedTurn === turn && !pending.revoked();
    queue.recoveryKey = () => {
      if (!activeWatch()) return;
      const current = activeTurn();
      if (current === turnId)
        return this.queueRecoveryRevocations === generation &&
          queue.submissionKey() === "\t" &&
          activeWatch() &&
          this.queueRecoveryRevocations === generation
          ? "\t"
          : undefined;
      return turn.ended &&
        current === undefined &&
        !pending.sawPanel() &&
        queue.matchesIdleDraft() &&
        activeWatch()
        ? "\r"
        : undefined;
    };
  }

  started(distinct: boolean): void {
    this.verifiedStarts++;
    this.distinctStarts += Number(distinct);
  }

  revokeIdleRecovery(): void {
    this.idleRecoveryRevocations++;
    if (this.queuedTurn?.ended) this.queuedTurn = undefined;
  }

  capture(
    underlying: RecoveryCheck,
    needsDistinctStart: boolean,
    unchecked: boolean,
  ): RecoveryCheck {
    const generation = () => {
      if (unchecked) return this.verifiedStarts + this.idleRecoveryRevocations;
      return needsDistinctStart ? this.distinctStarts : this.verifiedStarts;
    };
    const atPaste = generation();
    return { revoked: () => generation() !== atPaste || underlying.revoked() };
  }
}

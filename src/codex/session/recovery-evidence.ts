/** Track recovery revocation independently of confirmation receipts (C-API-31/73). */
import type { PreparedPaste, RecoveryCheck } from "../../core/input/paste-guard.ts";

export class CodexRecoveryEvidence {
  private verifiedStarts = 0;
  private distinctStarts = 0;
  private idleRecoveryRevocations = 0;
  private queuedTurn:
    | { id: string; ended: boolean; tabRevoked: boolean; wake: () => void }
    | undefined;

  /** Revoke working Tab. A matching ID preserves the draft until its owning end is verified. */
  revokeUncheckedRecovery = (turnId?: string): void => {
    this.idleRecoveryRevocations++;
    const queued = this.queuedTurn;
    if (queued?.id !== turnId) this.queuedTurn = undefined;
    else if (queued) queued.tabRevoked = true;
  };

  noteQueuedDraftOwnerEnded = (turnId: string): void => {
    const turn = this.queuedTurn;
    if (turn?.id !== turnId) return;
    turn.ended = true;
    turn.wake();
  };

  awaitsQueuedOwnerEnd = (turnId: string): boolean =>
    this.queuedTurn?.id === turnId && !this.queuedTurn.ended;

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
    const turn = { id: turnId, ended: false, tabRevoked: false, wake: completion.resolve };
    this.queuedTurn = turn;
    prepared.queuedDraftOwnerEnded = completion.promise;
    const retireDraft = prepared.finishQueuedDraft;
    prepared.finishQueuedDraft = () => {
      pending.stop();
      if (this.queuedTurn === turn) this.queuedTurn = undefined;
      retireDraft?.();
    };
    const revoked = () => this.queuedTurn !== turn || pending.revoked();
    const key = (): "\r" | "\t" | undefined => {
      const current = activeTurn();
      if (current === turnId)
        return !turn.tabRevoked && queue.submissionKey() === "\t" && !turn.tabRevoked
          ? "\t"
          : undefined;
      return turn.ended && current === undefined && !pending.sawPanel() && queue.matchesIdleDraft()
        ? "\r"
        : undefined;
    };
    queue.recovery = { revoked, key };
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

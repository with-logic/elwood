/** Track recovery revocation independently of confirmation receipts (C-API-31/73). */
import type { PreparedPaste, RecoveryCheck } from "../../core/input/paste-guard.ts";

export class CodexRecoveryEvidence {
  private verifiedStarts = 0;
  private distinctStarts = 0;
  private uncheckedRevocations = 0;
  private queueRevocations = 0;

  revokeNativeRecovery = (): void => {
    this.revokeUncheckedRecovery();
    this.queueRevocations++;
  };

  trackQueue(prepared: PreparedPaste, erase: () => void, activeTurn: () => string | undefined) {
    const queue = prepared.queue;
    if (!queue) return;
    queue.onErased = erase;
    const turnId = activeTurn();
    if (turnId === undefined || !prepared.attemptRecoveryTab) return;
    const pending = queue.watchNativePending();
    const retireDraft = prepared.finishQueuedDraft;
    prepared.finishQueuedDraft = () => {
      pending.stop();
      retireDraft?.();
    };
    const generation = this.queueRevocations;
    queue.mayRetry = () =>
      activeTurn() === turnId && this.queueRevocations === generation && !pending.appeared();
  }

  started(distinct: boolean): void {
    this.verifiedStarts++;
    this.distinctStarts += Number(distinct);
  }

  revokeUncheckedRecovery(): void {
    this.uncheckedRevocations++;
  }

  capture(
    underlying: RecoveryCheck,
    needsDistinctStart: boolean,
    unchecked: boolean,
  ): RecoveryCheck {
    const generation = () => {
      if (unchecked) return this.verifiedStarts + this.uncheckedRevocations;
      return needsDistinctStart ? this.distinctStarts : this.verifiedStarts;
    };
    const atPaste = generation();
    return { revoked: () => generation() !== atPaste || underlying.revoked() };
  }
}

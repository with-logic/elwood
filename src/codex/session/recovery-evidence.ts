/** Track recovery revocation independently of confirmation receipts (C-API-31/73). */
import type { NativePromptQueue, RecoveryCheck } from "../../core/input/paste-guard.ts";

export class CodexRecoveryEvidence {
  private verifiedStarts = 0;
  private distinctStarts = 0;
  private uncheckedRevocations = 0;
  private queueRevocations = 0;

  revokeNativeRecovery = (): void => {
    this.revokeUncheckedRecovery();
    this.queueRevocations++;
  };

  trackQueue(queue: NativePromptQueue, erase: () => void, activeTurn: () => string | undefined) {
    const turnId = activeTurn();
    const generation = this.queueRevocations;
    queue.onErased = erase;
    queue.mayRetry = () =>
      turnId !== undefined && activeTurn() === turnId && this.queueRevocations === generation;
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

/** Track native turn evidence independently of confirmation receipts (C-API-31/73). */
import type { RecoveryCheck } from "../../core/input/paste-guard.ts";

export class CodexRecoveryEvidence {
  private verifiedStarts = 0;
  private distinctStarts = 0;
  private nativeActivity = 0;

  started(distinct: boolean): void {
    this.verifiedStarts++;
    this.distinctStarts += Number(distinct);
  }

  observeActivity(native = true): void {
    this.nativeActivity += Number(native);
  }

  capture(
    underlying: RecoveryCheck,
    needsDistinctStart: boolean,
    unchecked: boolean,
  ): RecoveryCheck {
    const generation = () => {
      if (unchecked) return this.verifiedStarts + this.nativeActivity;
      return needsDistinctStart ? this.distinctStarts : this.verifiedStarts;
    };
    const atPaste = generation();
    return { revoked: () => generation() !== atPaste || underlying.revoked() };
  }
}

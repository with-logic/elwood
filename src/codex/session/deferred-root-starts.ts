/** Rollout starts awaiting a distinguishing submit echo after a predecessor timed out (C-API-73). */
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";

const maxDeferredRootTurnIds = 64;

/** Only the current physical owner can reclaim a deferred start. Extra IDs stay unassigned. */
export class DeferredRootStarts {
  private owner: SubmissionIdentity | undefined;
  private readonly turnIds = new Set<string>();

  private readonly ledger: SubmissionLedger;

  constructor(ledger: SubmissionLedger) {
    this.ledger = ledger;
  }

  remember(owner: SubmissionIdentity, turnId: string): void {
    if (owner !== this.owner) this.turnIds.clear();
    this.owner = owner;
    if (this.turnIds.size < maxDeferredRootTurnIds) this.turnIds.add(turnId);
  }

  get waiting(): boolean {
    return this.owner !== undefined && this.ledger.owns(this.owner);
  }

  confirm(owner: SubmissionIdentity, turnId: string): boolean {
    if (this.owner !== owner || !this.waiting) return false;
    this.owner = undefined;
    const started = this.turnIds.has(turnId);
    this.turnIds.clear();
    return started;
  }

  confirmCommitted(owner: SubmissionIdentity, turnId: string): boolean {
    return this.turnIds.has(turnId) && this.confirm(owner, turnId);
  }
}

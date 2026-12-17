/** Rollout starts awaiting a distinguishing submit echo after a predecessor timed out (C-API-73). */
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";

/** Only the current physical owner can reclaim a deferred start. Extra IDs stay unassigned. */
export class DeferredRootStarts {
  private owner: SubmissionIdentity | undefined;
  private readonly ids = new Set<string>();

  private readonly ledger: SubmissionLedger;

  constructor(ledger: SubmissionLedger) {
    this.ledger = ledger;
  }

  remember(owner: SubmissionIdentity, turnId: string): void {
    if (owner !== this.owner) this.ids.clear();
    this.owner = owner;
    if (this.ids.size < 64) this.ids.add(turnId);
  }

  get waiting(): boolean {
    return this.owner !== undefined && this.ledger.owns(this.owner);
  }

  confirm(owner: SubmissionIdentity, turnId: string): boolean {
    if (this.owner !== owner || !this.waiting) return false;
    this.owner = undefined;
    const started = this.ids.has(turnId);
    this.ids.clear();
    return started;
  }
}

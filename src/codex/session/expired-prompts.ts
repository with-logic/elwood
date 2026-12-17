/** Keep delayed Codex submit echoes from claiming a newer physical Enter (C-API-73). */

import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";

const maxUnresolvedDigests = 64;

export class ExpiredCodexPrompts {
  private physicalEnter: SubmissionIdentity | undefined;
  confirmedEnter: SubmissionIdentity | undefined;
  private readonly owners = new Map<string, () => boolean>();
  // Beyond the exact history, retain two-byte digest prefixes. A collision can only
  // withhold attribution. One extra timeout must not disown every later native turn.
  private overflow: { prefixes: Uint8Array; ownsFirst: () => boolean } | undefined;

  captureExpiry(ledger: SubmissionLedger, digest: string, discard: () => void): () => void {
    const owner = ledger.current;
    this.physicalEnter = owner;
    const ownsWrite = ledger.captureCallerWriteFence();
    return () => {
      if (owner && owner !== this.confirmedEnter)
        this.remember(digest, () => ownsWrite() && ledger.owns(owner));
      discard();
    };
  }

  /** Permission can arrive before either the rollout start or the submit echo. */
  unidentifiedEnter(ledger: SubmissionLedger) {
    const owner = this.physicalEnter;
    return owner && owner !== this.confirmedEnter && ledger.owns(owner) ? owner : undefined;
  }

  remember(digest: string, stillOwnsInput: () => boolean): void {
    // Keep the earliest owner when several identical sends expire.
    if (this.owners.has(digest)) return;
    if (this.owners.size < maxUnresolvedDigests) this.owners.set(digest, stillOwnsInput);
    else {
      this.overflow ??= { prefixes: new Uint8Array(65_536), ownsFirst: stillOwnsInput };
      this.overflow.prefixes[Number.parseInt(digest.slice(0, 4), 16)] = 1;
    }
  }

  get hasHistory(): boolean {
    return this.owners.size > 0;
  }

  classify(digest: string): "superseded" | "still_owned" | undefined {
    const ownsExact = this.owners.get(digest);
    if (ownsExact) return ownsExact() ? "still_owned" : "superseded";
    const overflow = this.overflow;
    if (overflow?.prefixes[Number.parseInt(digest.slice(0, 4), 16)] && !overflow.ownsFirst())
      return "superseded";
    return undefined;
  }
}

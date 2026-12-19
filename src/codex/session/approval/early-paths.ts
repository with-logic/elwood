/** Remember authenticated permission paths until Codex identifies the root turn (PRD §5.7). */
import { maxNativeTurnIdCodeUnits } from "../../../runtime/session/prompt-submissions/history.ts";
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../../runtime/session/submission-ledger.ts";

const maxEarlyPaths = 64;
type EarlyPath = {
  readonly path: string;
  readonly sessionId: string;
  readonly enter: SubmissionIdentity | undefined;
};

export class EarlyPermissionPaths {
  private readonly recent = new Map<string, EarlyPath>();
  private readonly ledger: SubmissionLedger;

  constructor(ledger: SubmissionLedger) {
    this.ledger = ledger;
  }

  remember(sessionId: string, turnId: string, path: string) {
    if (turnId.length > maxNativeTurnIdCodeUnits || !turnId.trim()) return;
    this.recent.delete(turnId);
    this.recent.set(turnId, { path, sessionId, enter: this.ledger.physicalEnter });
    if (this.recent.size > maxEarlyPaths) this.recent.delete(this.recent.keys().next().value!);
  }

  take(sessionId: string, turnId: string) {
    const entry = this.recent.get(turnId);
    this.recent.delete(turnId);
    return entry?.sessionId === sessionId && entry.enter === this.ledger.physicalEnter
      ? entry.path
      : undefined;
  }
}

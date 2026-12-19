/** Codex root eligibility after completion or replacement (PRD §5.4, C-CODEX-31). */
import {
  maxNativeTurnIdCodeUnits,
  maxNativeTurnIds,
} from "../../runtime/session/prompt-submissions/history.ts";
import type { SubmissionIdentity } from "../../runtime/session/submission-ledger.ts";

const recentTurnLimit = 64;

export class CodexRootHistory {
  private readonly pastRoots = new Set<string>();
  private readonly recent = new Map<string, SubmissionIdentity | undefined>();

  accepts(turnId: string): boolean {
    if (turnId.length > maxNativeTurnIdCodeUnits || !turnId.trim()) return false;
    return !(this.recent.has(turnId) || this.pastRoots.has(turnId));
  }

  /** Every retirement refreshes the recent window. Only that window keeps permission
   * owners. Session retention also keeps the ID after eviction if capacity permits. */
  retire(
    turnId: string,
    retention: "session" | "recent",
    ambiguousPermissionOwner?: SubmissionIdentity,
  ): void {
    if (retention === "session" && this.pastRoots.size < maxNativeTurnIds)
      this.pastRoots.add(turnId);
    this.recent.delete(turnId);
    this.recent.set(turnId, ambiguousPermissionOwner);
    if (this.recent.size > recentTurnLimit) this.recent.delete(this.recent.keys().next().value!);
  }

  ambiguousPermissionOwner(turnId: string): SubmissionIdentity | undefined {
    return this.recent.get(turnId);
  }
}

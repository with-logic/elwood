/** Keep starts already explained by an unmatched Codex submit out of paste attribution (C-API-31). */
import { maxNativeTurnIdCodeUnits } from "../../runtime/session/prompt-submissions/history.ts";

const maxRetainedIds = 64;

export class UnmatchedSubmitStarts {
  private readonly startObservedByTurnId = new Map<string, boolean>();
  private hasUnseenEviction = false;

  /** An echo without an identified Enter reserves its own native start. */
  remember(turnId: string): void {
    if (turnId.length > maxNativeTurnIdCodeUnits || this.startObservedByTurnId.has(turnId)) return;
    this.record(turnId, false);
  }

  /** Record a verified start before its echo can arrive. Return true if that
   * start was already accounted for, or if the history cannot place it safely. */
  excludesStart(turnId: string): boolean {
    if (turnId.length > maxNativeTurnIdCodeUnits) return true;
    const known = this.startObservedByTurnId.has(turnId);
    this.record(turnId, true);
    return known || this.hasUnseenEviction;
  }

  private record(turnId: string, startObserved: boolean): void {
    if (
      !this.startObservedByTurnId.has(turnId) &&
      this.startObservedByTurnId.size === maxRetainedIds
    ) {
      const [oldestId, observed] = this.startObservedByTurnId.entries().next().value!;
      this.startObservedByTurnId.delete(oldestId);
      // An evicted first start can still arrive. Prefer hook or screen evidence
      // when the retained history cannot identify the start.
      if (!observed) this.hasUnseenEviction = true;
    }
    this.startObservedByTurnId.set(turnId, startObserved);
  }
}

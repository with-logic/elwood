/** Keep starts already explained by an unmatched Codex submit out of paste attribution (C-API-31). */
import { maxNativeTurnIdCodeUnits } from "../../runtime/session/prompt-submissions/history.ts";

const maxRetainedIds = 64;
type Start = { readonly observed: boolean; readonly queued: boolean };

export class UnmatchedSubmitStarts {
  private readonly starts = new Map<string, Start>();
  private hasUnseenEviction = false;

  /** An echo without an identified Enter reserves its own native start. */
  remember(turnId: string, queued = false): void {
    if (turnId.length > maxNativeTurnIdCodeUnits) return;
    const prior = this.starts.get(turnId);
    if (!prior || queued) this.record(turnId, { observed: prior?.observed ?? false, queued });
  }

  /** A matched Tab echo stays distinct from Enter when its delayed rollout start arrives. */
  wasQueued(turnId: string): boolean {
    return this.starts.get(turnId)?.queued === true;
  }

  /** Record a verified start before its echo can arrive. Return true if that
   * start was already accounted for, or if the history cannot place it safely. */
  excludesStart(turnId: string): boolean {
    if (turnId.length > maxNativeTurnIdCodeUnits) return true;
    const known = this.starts.get(turnId);
    this.record(turnId, { observed: true, queued: known?.queued ?? false });
    return known !== undefined || this.hasUnseenEviction;
  }

  private record(turnId: string, start: Start): void {
    if (!this.starts.has(turnId) && this.starts.size === maxRetainedIds) {
      const [oldestId, oldest] = this.starts.entries().next().value!;
      this.starts.delete(oldestId);
      // An evicted first start can still arrive. Prefer hook or screen evidence
      // when the retained history cannot identify the start.
      if (!oldest.observed) this.hasUnseenEviction = true;
    }
    this.starts.set(turnId, start);
  }
}

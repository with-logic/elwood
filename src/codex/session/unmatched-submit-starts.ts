/** Keep starts already explained by an unmatched Codex submit out of paste attribution (C-API-31). */
import { maxNativeTurnIdCodeUnits } from "../../runtime/session/prompt-submissions/history.ts";

const maxRetainedIds = 64;
type Start = { readonly observed: boolean; readonly queuedDigest: string | undefined };

export class UnmatchedSubmitStarts {
  private readonly starts = new Map<string, Start>();
  private hasUnseenEviction = false;
  private hasUnseenQueueEviction = false;

  /** An echo without an identified Enter reserves its own native start. */
  remember(turnId: string, queuedDigest?: string): void {
    if (turnId.length > maxNativeTurnIdCodeUnits) return;
    const prior = this.starts.get(turnId);
    if (!prior || queuedDigest !== undefined)
      this.record(turnId, { observed: prior?.observed ?? false, queuedDigest });
  }

  /** A matched Tab echo stays distinct from Enter when its delayed rollout start arrives. */
  queuedDigest(turnId: string): string | undefined {
    return this.starts.get(turnId)?.queuedDigest;
  }

  /** After losing a queued start ID, only the actual Enter echo can identify its owner. */
  blocksEnterOwner(turnId: string): boolean {
    return this.hasUnseenQueueEviction || this.queuedDigest(turnId) !== undefined;
  }

  /** Record a verified start before its echo can arrive. Return true if that
   * start was already accounted for, or if the history cannot place it safely. */
  excludesStart(turnId: string): boolean {
    if (turnId.length > maxNativeTurnIdCodeUnits) return true;
    const known = this.starts.get(turnId);
    this.record(turnId, { observed: true, queuedDigest: known?.queuedDigest });
    return known !== undefined || this.hasUnseenEviction;
  }

  private record(turnId: string, start: Start): void {
    if (!this.starts.has(turnId) && this.starts.size === maxRetainedIds) {
      const [oldestId, oldest] = this.starts.entries().next().value!;
      this.starts.delete(oldestId);
      // An evicted first start can still arrive. Prefer hook or screen evidence
      // when the retained history cannot identify the start.
      if (!oldest.observed) {
        this.hasUnseenEviction = true;
        if (oldest.queuedDigest !== undefined) this.hasUnseenQueueEviction = true;
      }
    }
    this.starts.set(turnId, start);
  }
}

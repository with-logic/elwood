/** Keep starts already explained by an unmatched Codex submit out of paste attribution (C-API-31). */
import { maxNativeTurnIdCodeUnits } from "../../runtime/session/prompt-submissions/history.ts";

const maxRetainedIds = 64;
type QueuedEcho = {
  readonly digest: string;
  readonly length: number;
  readonly first: string | undefined;
};
type Start = { readonly observed: boolean; readonly queued: QueuedEcho | undefined };

export class UnmatchedSubmitStarts {
  private readonly starts = new Map<string, Start>();
  private hasUnseenEviction = false;
  private hasUnseenQueueEviction = false;

  /** An echo without an identified Enter reserves its own native start. */
  remember(turnId: string, queued?: QueuedEcho): void {
    if (turnId.length > maxNativeTurnIdCodeUnits) return;
    const prior = this.starts.get(turnId);
    if (!prior || queued !== undefined)
      this.record(turnId, { observed: prior?.observed ?? false, queued });
  }

  rememberQueued(turnId: string, prompt: string, digest: string): void {
    this.remember(turnId, { digest, length: prompt.length, first: prompt[0] });
  }

  /** Native Codex submit text is already canonical. Check a bounded hint before hashing it. */
  queuedDigest(turnId: string, prompt: string): string | undefined {
    const queued = this.starts.get(turnId)?.queued;
    if (queued && queued.length === prompt.length && queued.first === prompt[0])
      return queued.digest;
    return undefined;
  }

  /** After losing a queued start ID, only the actual Enter echo can identify its owner. */
  blocksEnterOwner(turnId: string): boolean {
    return this.hasUnseenQueueEviction || this.starts.get(turnId)?.queued !== undefined;
  }

  /** Record a verified start before its echo can arrive. Return true if that
   * start was already accounted for, or if the history cannot place it safely. */
  excludesStart(turnId: string): boolean {
    if (turnId.length > maxNativeTurnIdCodeUnits) return true;
    const known = this.starts.get(turnId);
    this.record(turnId, { observed: true, queued: known?.queued });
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
        if (oldest.queued !== undefined) this.hasUnseenQueueEviction = true;
      }
    }
    this.starts.set(turnId, start);
  }
}

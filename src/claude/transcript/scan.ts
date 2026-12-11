/** Bounded forward scans for live Claude transcript observation (PRD §5.4, §9.2). */
import {
  type ChunkBudget,
  type DrainContext,
  newTerminalBudget,
} from "../../core/transcript/drain.ts";
import type { ChunkRead, TranscriptCursor } from "./cursor.ts";
/** A watcher-wide pass reads at most 16 × 256 KiB (§9.2). */
export const chunksPerPass = 16;

export function scanCursor(
  context: DrainContext<TranscriptCursor>,
  cursor: TranscriptCursor,
  budget: ChunkBudget,
  read = (): ChunkRead => cursor.readLiveChunk(),
): boolean {
  while (budget.chunks > 0) {
    budget.chunks--;
    const chunk = context.readFs(cursor.path, read);
    if (chunk?.text) context.lines.emitLines(cursor.path, chunk.text, cursor);
    if (!chunk?.canContinueNow) return false;
  }
  return true;
}

/** Snapshot up to 256 watched paths before emitting and spend at most 256 chunks (64 MiB).
 * Unavailable or nonadvancing cursors finish this Stop pass and remain eligible for polling. */
export function boundedStopScan(
  context: DrainContext<TranscriptCursor>,
  cursors: ReadonlyMap<string, TranscriptCursor>,
  finished: () => boolean,
  onBacklog: (pass: () => boolean) => void,
): void {
  const limit = newTerminalBudget();
  const pending = new Map(
    cursors
      .values()
      .take(limit.chunks)
      .map(
        (cursor) => [cursor, context.readFs(cursor.path, () => cursor.captureStopRead())] as const,
      ),
  );
  function pass(): boolean {
    const budget = { chunks: chunksPerPass };
    for (const [cursor, read] of pending) {
      if (finished()) return false;
      if (read && cursors.get(cursor.path) === cursor) {
        cursor.runInitialRetry(budget);
        if (scanCursor(context, cursor, budget, read)) break;
      }
      pending.delete(cursor);
      if (budget.chunks === 0) break;
    }
    context.drops.flushPass();
    limit.chunks -= chunksPerPass;
    return pending.size > 0 && limit.chunks > 0;
  }
  if (pass()) onBacklog(pass);
}

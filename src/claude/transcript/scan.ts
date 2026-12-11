/** Bounded forward scans for live Claude transcript observation (PRD §5.4, §9.2). */
import {
  type ChunkBudget,
  type DrainContext,
  newTerminalBudget,
} from "../../core/transcript/drain.ts";
import type { ChunkRead, TranscriptCursor } from "./cursor.ts";
/** A watcher-wide pass reads at most 16 × 256 KiB (§9.2). */
export const chunksPerPass = 16;

type ScanPass = "paused" | "backlog" | "failed";
export type WriteScanResult = "complete" | "backlog" | "failed";

export function scanCursor(
  context: DrainContext<TranscriptCursor>,
  cursor: TranscriptCursor,
  budget: ChunkBudget,
  read = (): ChunkRead => cursor.readLiveChunk(),
): ScanPass {
  while (budget.chunks > 0) {
    budget.chunks--;
    const chunk = context.readFs(cursor.path, read);
    if (chunk === undefined) return "failed";
    if (chunk.text) context.lines.emitLines(cursor.path, chunk.text, cursor);
    if (!chunk.canContinueNow) return "paused";
  }
  return "backlog";
}

/** A bounded pass of one observed main path can attest EOF for physical input. */
export function scanWriteBoundary(
  context: DrainContext<TranscriptCursor>,
  locate: () => TranscriptCursor | undefined,
  onDeliveryFailure: (error: unknown) => void,
): WriteScanResult {
  const cursor = locate();
  if (!cursor) return "failed";
  try {
    const boundary = context.readFs(cursor.path, () => cursor.captureReadBoundary());
    if (!boundary) return "failed";
    const result = scanCursor(context, cursor, { chunks: chunksPerPass }, () =>
      locate() === cursor ? boundary.read() : { text: "", canContinueNow: false },
    );
    context.drops.flushPass();
    if (result === "failed" || locate() !== cursor) return "failed";
    const caughtUp = context.readFs(cursor.path, boundary.caughtUp);
    if (caughtUp === undefined) return "failed";
    return caughtUp ? "complete" : "backlog";
  } catch (error) {
    // A delivery failure can leave later records in an already-consumed chunk unseen.
    onDeliveryFailure(error);
    return "failed";
  }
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
        (cursor) =>
          [cursor, context.readFs(cursor.path, () => cursor.captureReadBoundary().read)] as const,
      ),
  );
  function pass(): boolean {
    const budget = { chunks: chunksPerPass };
    for (const [cursor, read] of pending) {
      if (finished()) return false;
      if (read && cursors.get(cursor.path) === cursor) {
        cursor.runInitialRetry(budget);
        if (scanCursor(context, cursor, budget, read) === "backlog") break;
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

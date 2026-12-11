/**
 * Best-effort live observation of Codex transcript JSONL items, bounded.
 * Implements PRD §7A and §5.4 (C-API-12): committed message/tool/reasoning items
 * are sourced from the JSONL transcript Codex writes; reads are bounded (fixed-size
 * chunks, a max-pending ceiling, a per-scan chunk budget) so a hundreds-of-MiB file
 * never OOMs or blocks the event loop, and lost committed data is surfaced through
 * bounded, content-free drop notices. A transcript not created yet is waited on silently;
 * one removed after it existed is a read race that warns (§5.7, C-CODEX-23).
 */

import { runContained } from "../../core/contained.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import { BoundedTranscriptCursor } from "../../core/transcript/cursor.ts";
import { observedSize } from "../../core/transcript/cursor-io.ts";
import {
  type ChunkBudget,
  type DrainContext,
  drainToBudget,
  newTerminalBudget,
} from "../../core/transcript/drain.ts";
import { DropReporter, ReadErrorReporter } from "../../core/transcript/drops.ts";
import { recoverFromPollError } from "../../core/transcript/poll-recovery.ts";
import { CodexLineEmitter, type CodexTranscriptDelivery } from "./emit.ts";
import { readFreshCodexTurn } from "./fresh-turn.ts";
import { CodexTranscriptFsGuard } from "./fs-guard.ts";
import { type CodexRolloutBoundary, codexRolloutBoundary } from "./turn-end.ts";
import type { CodexTranscriptNotices } from "./watcher-config.ts";

export type {
  TranscriptDropNotice as CodexDropNotice,
  TranscriptReadErrorNotice as CodexReadErrorNotice,
} from "../../core/transcript/drops.ts";
export type { CodexTranscriptNotices } from "./watcher-config.ts";

const defaultScanIntervalMs = 250; // poll cadence: transcript activity is not latency-critical
/** Read passes per scan (×256 KiB ≈ 4 MiB): a huge delta drains across ticks, not one block. */
const scanChunksPerScan = 16;

export class CodexTranscriptWatcher {
  private cursor: BoundedTranscriptCursor | undefined;
  private pendingResume: BoundedTranscriptCursor | undefined;
  private interval: ReturnType<typeof setInterval> | undefined;
  // A permanent terminal latch: once finished, no scan/flush/observe restarts it.
  private finished = false;
  private readonly guard: CodexTranscriptFsGuard;
  private readonly drops: DropReporter;
  private readonly lines: CodexLineEmitter;
  private readonly onPollError: ((error: unknown) => void) | undefined;
  // ONE budget shared across every flush() for a watcher's whole lifetime.
  private readonly terminalBudget: ChunkBudget = newTerminalBudget();
  private readonly scanIntervalMs: number | undefined;
  // Drain-slice clock; undefined in production. See watcher-config.ts.
  private readonly now: (() => number) | undefined;

  private readonly onBoundary: ((boundary: CodexRolloutBoundary) => void) | undefined;

  constructor(
    elwoodSessionId: string,
    emit: CodexTranscriptDelivery,
    notices: CodexTranscriptNotices = {},
    onBoundary?: (boundary: CodexRolloutBoundary) => void,
  ) {
    this.onBoundary = onBoundary;
    this.drops = new DropReporter(elwoodSessionId, notices.onDrop);
    const readErrors = new ReadErrorReporter(elwoodSessionId, notices.onReadError);
    this.guard = new CodexTranscriptFsGuard(readErrors);
    this.lines = new CodexLineEmitter(
      elwoodSessionId,
      (event, replay) => {
        const boundary = !replay && this.onBoundary ? codexRolloutBoundary(event.item) : undefined;
        emit(event, replay);
        this.observeBoundary(boundary);
      },
      this.drops,
    );
    this.onPollError = notices.onPollError;
    this.scanIntervalMs = notices.scanIntervalMs;
    this.now = notices.now;
  }

  /** Save a pre-PTY EOF. Publish its appends only once the resumed launch commits. */
  seedResume(cursor: BoundedTranscriptCursor | undefined): void {
    this.pendingResume = cursor;
  }

  startSeededResume(): void {
    const cursor = this.pendingResume;
    this.pendingResume = undefined;
    if (cursor !== undefined) this.watch(cursor);
  }

  // Begin watching `path`, baselining at its CURRENT end so history is NOT replayed.
  // A matching pending resume keeps its pre-PTY cursor until launch commit. This
  // also does nothing if already watching this path or finished. A switch drops the old path.
  observe(path: string, freshNativeSessionId?: string): void {
    if (this.finished || this.cursor?.path === path || this.pendingResume?.path === path) return;
    this.pendingResume = undefined;
    this.stop();
    const initial = this.guard.read(path, () => {
      const size = observedSize(path);
      const fresh =
        size !== undefined && freshNativeSessionId
          ? readFreshCodexTurn(path, size, freshNativeSessionId)
          : undefined;
      return {
        cursor: new BoundedTranscriptCursor(path, { size: fresh?.committed ?? size }),
        fresh,
      };
    });
    if (initial) {
      this.watch(initial.cursor);
      this.observeBoundary(initial.fresh?.open);
      if (initial.fresh?.dropped) this.drops.emitDrop(path, "unparseable");
    } else this.cursor = undefined;
  }

  private observeBoundary(boundary: CodexRolloutBoundary | undefined): void {
    const observe = this.onBoundary;
    if (boundary && observe) runContained(() => observe(boundary));
  }

  private watch(cursor: BoundedTranscriptCursor): void {
    this.cursor = cursor;
    // A scan() throw (a throwing drop/activity/warning listener) must not escape the
    // timer as an uncaught exception — contain it, stop, and route a bounded live
    // diagnostic through the poll recovery both adapters share.
    this.interval = outsideStopInput(() =>
      setInterval(() => this.poll(), this.scanIntervalMs ?? defaultScanIntervalMs),
    );
    this.interval.unref?.();
  }

  /** One `scan()` that never throws, as the poll timer runs it: a failure finishes the
   * watcher and reports `onPollError`. For callers that scan from their own timers. */
  poll(): void {
    try {
      this.scan();
    } catch (error) {
      recoverFromPollError(this, this.onPollError, error);
    }
  }

  // One bounded scan pass: read up to a per-pass chunk budget of new committed bytes
  // (a large delta streams across ticks), emit complete lines, retain the partial.
  scan(): void {
    const cursor = this.cursor;
    if (this.finished || !cursor) return;
    const budget = { chunks: scanChunksPerScan };
    while (budget.chunks > 0) {
      budget.chunks -= 1;
      // Each read is sized by its own stat: a file not created yet reads nothing, and a
      // removal after it existed throws for the guard rather than reading as a truncation.
      const chunk = this.guard.read(cursor.path, () => cursor.readLiveChunk());
      if (!chunk) break; // contained FS failure; keep last offset
      if (chunk.text.length > 0) this.lines.emitLines(cursor.path, chunk.text, cursor);
      if (!chunk.canContinueNow) break;
    } // budget exhausted with more to read: the next scan tick resumes here.
    this.drops.flushPass(); // bounded drop delivery: one warning per (path, cause) per scan
  }

  // Bounded terminal flush: drain to EOF against the SHARED terminal budget and a
  // wall-clock slice, dropping any leftover backlog content-free (never an unbounded
  // synchronous loop), then flush the final partial line. No-op once finished so a
  // second finish() (PTY-exit path + runtime cleanup) cannot re-drain the backlog.
  flush(): void {
    if (this.finished || !this.cursor) return;
    drainToBudget(this.drainContext(), [this.cursor], this.terminalBudget);
  }

  // Flush trailing partials, then permanently stop. Idempotent (`finished` gates a
  // second call) and terminal; `stop()` runs in `finally` so a throwing drain still
  // clears the timer (no leaked interval).
  finish(): void {
    if (this.finished) return;
    try {
      this.flush();
    } finally {
      this.finished = true;
      this.pendingResume = undefined;
      this.stop();
    }
  }

  stop(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = undefined;
  }

  private drainContext(): DrainContext<BoundedTranscriptCursor> {
    return {
      readFs: this.guard.read.bind(this.guard),
      lines: this.lines,
      drops: this.drops,
      ...(this.now === undefined ? {} : { now: this.now }),
    };
  }
}

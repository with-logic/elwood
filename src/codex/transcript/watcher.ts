/**
 * Poll committed Codex JSONL records with bounded reads and content-free drop
 * notices (§7A, §5.4, C-API-12). Wait for absent files and warn on removal (§5.7).
 */

import { outsideStopInput } from "../../core/stop-input.ts";
import type { BoundedTranscriptCursor } from "../../core/transcript/cursor.ts";
import {
  type ChunkBudget,
  type DrainContext,
  drainToBudget,
  newTerminalBudget,
} from "../../core/transcript/drain.ts";
import { DropReporter, ReadErrorReporter } from "../../core/transcript/drops.ts";
import { recoverFromPollError } from "../../core/transcript/poll-recovery.ts";
import { CodexLineEmitter, type CodexTranscriptDelivery } from "./emit.ts";
import { CodexOpenTurn, codexTranscriptBaseline } from "./fresh-turn.ts";
import { CodexTranscriptFsGuard } from "./fs-guard.ts";
import { CodexLiveCursor } from "./live-cursor.ts";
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
  private provisional: { nativeSessionId: string; turn: CodexOpenTurn } | undefined;
  private unverifiedPrefix = false;
  get startupPrefixUnverified(): boolean {
    return !this.provisional && this.unverifiedPrefix;
  }
  private pendingResume: BoundedTranscriptCursor | undefined;
  private interval: ReturnType<typeof setInterval> | undefined;
  private finished = false;
  private readonly guard: CodexTranscriptFsGuard;
  private readonly drops: DropReporter;
  private readonly lines: CodexLineEmitter;
  private readonly notices: CodexTranscriptNotices;
  private readonly terminalBudget: ChunkBudget = newTerminalBudget();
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
      (event, replay, verified) => {
        const boundary =
          verified && !replay && this.onBoundary ? codexRolloutBoundary(event.item) : undefined;
        emit(event, replay);
        this.observeBoundary(boundary);
      },
      this.drops,
    );
    this.notices = { ...notices };
  }

  seedResume(cursor: BoundedTranscriptCursor | undefined): void {
    this.pendingResume = cursor;
  }

  startSeededResume(): void {
    const cursor = this.pendingResume;
    this.pendingResume = undefined;
    if (cursor !== undefined) this.watch(cursor);
  }

  /** Preserve public activity before SessionStart identifies the native session. */
  observeFirstPath(path: string, nativeSessionId: string): void {
    if (this.finished || this.cursor || this.pendingResume) return;
    this.provisional = { nativeSessionId, turn: new CodexOpenTurn() };
    this.attach(path, nativeSessionId, true);
  }

  /** A fresh startup hook may recover its open turn. Other attachments observe forward from EOF. */
  observe(path: string, nativeSessionId?: string, recoverOpenTurn = true): void {
    if (this.finished || this.pendingResume?.path === path) return;
    const provisional = this.provisional;
    this.provisional = undefined;
    const promote = recoverOpenTurn && provisional?.nativeSessionId === nativeSessionId;
    if (this.cursor?.path === path && (!provisional || promote)) {
      const rejected = this.cursor instanceof CodexLiveCursor && this.cursor.rejectedForBoundaries;
      if (provisional && rejected) this.unverifiedPrefix = true;
      else this.observeBoundary(provisional?.turn.open);
      return;
    }
    this.pendingResume = undefined;
    this.attach(path, nativeSessionId, recoverOpenTurn);
  }

  private attach(
    path: string,
    nativeSessionId: string | undefined,
    recoverOpenTurn: boolean,
  ): void {
    this.stop();
    this.unverifiedPrefix = recoverOpenTurn && nativeSessionId !== undefined;
    const initial = this.guard.read(path, () =>
      codexTranscriptBaseline(path, nativeSessionId, recoverOpenTurn),
    );
    if (initial) {
      const { cursor, prefix } = initial;
      this.unverifiedPrefix &&= prefix?.drop !== undefined || "readError" in initial;
      if (nativeSessionId !== undefined) {
        cursor.onReadError = (error) => this.guard.report(path, error);
        cursor.onHeaderDrop = (cause) => this.drops.drop(path, cause);
      }
      this.watch(cursor);
      this.observeBoundary(prefix?.open);
      if (prefix?.drop) this.drops.emitDrop(path, prefix.drop);
      if ("readError" in initial) this.guard.report(path, initial.readError);
    } else this.cursor = undefined;
  }

  private observeBoundary(boundary: CodexRolloutBoundary | undefined): void {
    const observe = this.onBoundary;
    if (this.provisional) this.provisional.turn.observe(boundary);
    else if (boundary && observe) observe(boundary);
  }

  private watch(cursor: BoundedTranscriptCursor): void {
    this.cursor = cursor;
    this.interval = outsideStopInput(() =>
      setInterval(() => this.poll(), this.notices.scanIntervalMs ?? defaultScanIntervalMs),
    );
    this.interval.unref?.();
  }

  poll(): void {
    try {
      this.scan();
    } catch (error) {
      recoverFromPollError(this, this.notices.onPollError, error);
    }
  }

  // Each pass emits complete lines within a fixed budget and retains the partial.
  scan(): void {
    const cursor = this.cursor;
    if (this.finished || !cursor) return;
    const budget = { chunks: scanChunksPerScan };
    while (budget.chunks > 0) {
      budget.chunks -= 1;
      // A missing file waits on creation. Removing one already observed warns.
      const chunk = this.guard.read(cursor.path, () => cursor.readLiveChunk());
      if (!chunk) break; // contained FS failure; keep last offset
      if (chunk.text.length > 0) this.lines.emitLines(cursor.path, chunk.text, cursor);
      if (!chunk.canContinueNow) break;
    } // budget exhausted with more to read: the next scan tick resumes here.
    this.drops.flushPass(); // bounded drop delivery: one warning per (path, cause) per scan
  }

  // All terminal flushes share one byte budget and bounded time slices.
  flush(): void {
    if (this.finished || !this.cursor) return;
    drainToBudget(this.drainContext(), [this.cursor], this.terminalBudget);
  }

  // Permanently stop after flushing trailing partials, even when a listener throws.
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
      ...(this.notices.now === undefined ? {} : { now: this.notices.now }),
    };
  }
}

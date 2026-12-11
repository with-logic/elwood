/** Bounded Codex transcript observation (§7A, C-API-12, C-CODEX-23). */
import { outsideStopInput } from "../../core/stop-input.ts";
import type { BoundedTranscriptCursor } from "../../core/transcript/cursor.ts";
import {
  type ChunkBudget,
  type DrainContext,
  drainToBudget,
  newTerminalBudget,
} from "../../core/transcript/drain.ts";
import { DropReporter, ReadErrorReporter } from "../../core/transcript/drops.ts";
import { stopTranscriptAfterFailure } from "../../core/transcript/failure-recovery.ts";
import { isValidCodexRolloutPath } from "../../state/codex-rollout.ts";
import { CodexLineEmitter, type CodexTranscriptDelivery } from "./emit.ts";
import type { CodexStartupPrefix, CodexStartupTurn } from "./fresh-turn.ts";
import { CodexTranscriptFsGuard } from "./fs-guard.ts";
import { openCodexRolloutCursor } from "./open-rollout.ts";
import type { CodexRolloutBoundary } from "./rollout-boundary.ts";
import type { CodexRolloutCursor } from "./rollout-cursor.ts";
import type { CodexTranscriptWatcherOptions } from "./watcher-config.ts";

export type {
  TranscriptDropNotice as CodexDropNotice,
  TranscriptReadErrorNotice as CodexReadErrorNotice,
} from "../../core/transcript/drops.ts";
export type { CodexTranscriptNotices } from "./watcher-config.ts";

const defaultScanIntervalMs = 250; // poll cadence: transcript activity is not latency-critical
/** Read passes per scan (×256 KiB ≈ 4 MiB): a huge delta drains across ticks, not one block. */
const scanChunksPerScan = 16;

export class CodexTranscriptWatcher {
  private cursor: CodexRolloutCursor | undefined;
  private pendingResume: CodexRolloutCursor | undefined;
  private interval: ReturnType<typeof setInterval> | undefined;
  private finished = false;
  private scanning = false;
  private observedStartup = false;
  private readonly readErrors: ReadErrorReporter;
  private readonly guard: CodexTranscriptFsGuard;
  private readonly drops: DropReporter;
  private readonly lines: CodexLineEmitter;
  private readonly onScan: CodexTranscriptWatcherOptions["onScan"];
  private readonly onPollError: ((error: unknown) => void) | undefined;
  private readonly terminalBudget: ChunkBudget = newTerminalBudget();
  private readonly scanIntervalMs: number | undefined;
  private readonly now: (() => number) | undefined;

  constructor(
    elwoodSessionId: string,
    emit: CodexTranscriptDelivery,
    options: CodexTranscriptWatcherOptions = {},
  ) {
    this.drops = new DropReporter(elwoodSessionId, options.onDrop);
    this.readErrors = new ReadErrorReporter(elwoodSessionId, options.onReadError);
    this.guard = new CodexTranscriptFsGuard(this.readErrors);
    this.lines = new CodexLineEmitter(elwoodSessionId, emit, this.drops);
    this.onPollError = options.onPollError;
    this.onScan = options.onScan;
    this.scanIntervalMs = options.scanIntervalMs;
    this.now = options.now;
  }

  seedResume(cursor: CodexRolloutCursor | undefined): void {
    this.pendingResume = cursor;
  }
  startSeededResume(): void {
    const cursor = this.pendingResume;
    this.pendingResume = undefined;
    if (cursor !== undefined) this.watch(cursor);
  }

  observe(
    path: string,
    nativeSessionId?: string,
    isFreshRootSession = false,
    onStartupBoundary?: (boundary: CodexRolloutBoundary) => void,
    onStartupPrefix?: (boundaries: readonly CodexRolloutBoundary[]) => void,
  ): CodexStartupTurn | undefined {
    if (this.finished) return;
    const shouldReadStartupPrefix =
      isFreshRootSession && !this.observedStartup && !!nativeSessionId;
    this.observedStartup ||= shouldReadStartupPrefix;
    const hold = shouldReadStartupPrefix ? ({ state: "hold" } as const) : undefined;
    if (!isValidCodexRolloutPath(path)) {
      this.guard.rejectInvalidPath();
      return hold;
    }
    const registered = this.pendingResume ?? this.cursor;
    let prefix: CodexStartupPrefix | undefined;
    let cursor: CodexRolloutCursor;
    if (registered?.path === path) {
      const observation = this.guard.read(path, () => {
        registered.observeSession(nativeSessionId);
        return {
          prefix: shouldReadStartupPrefix ? registered.promotedStartup(nativeSessionId) : undefined,
        };
      });
      if (!observation) return hold;
      prefix = observation.prefix;
      cursor = registered;
    } else {
      this.pendingResume = undefined;
      this.stop();
      const opened = this.guard.read(path, () =>
        openCodexRolloutCursor(path, nativeSessionId, shouldReadStartupPrefix),
      );
      this.cursor = opened?.cursor;
      if (!opened) return hold;
      this.watch(opened.cursor);
      if (opened.startupReadError !== undefined) {
        this.readErrors.record(path, opened.startupReadError);
        return hold;
      }
      cursor = opened.cursor;
      prefix = cursor.startupPrefix;
    }
    if (!prefix) return undefined;
    cursor.startupPrefix = undefined;
    if (prefix.kind === "dropped") {
      this.drops.emitDrop(path, prefix.drop);
    } else {
      if (prefix.boundaries) onStartupPrefix?.(prefix.boundaries);
      if (prefix.kind === "pending") cursor.onStartupBoundary = onStartupBoundary;
    }
    return prefix.turn;
  }
  private watch(cursor: CodexRolloutCursor): void {
    this.cursor = cursor;
    this.interval = outsideStopInput(() =>
      setInterval(() => this.poll(), this.scanIntervalMs ?? defaultScanIntervalMs),
    );
    this.interval.unref?.();
  }
  /** Timer-safe scan. A thrown listener finishes the watcher and reports onPollError. */
  poll(): void {
    try {
      this.scan();
    } catch (error) {
      stopTranscriptAfterFailure(this, this.onPollError, error);
    }
  }
  scan(): void {
    const cursor = this.cursor;
    if (this.finished || !cursor) return;
    // Synchronous record listeners can re-enter scan before the current pass delivers its records.
    if (this.scanning) return;
    this.scanning = true;
    let caughtUp: boolean | undefined;
    try {
      const checkEnd = this.scanCursor(cursor);
      this.drops.flushPass();
      this.onScan?.(() => {
        if (!checkEnd || this.finished || this.cursor !== cursor) return false;
        caughtUp ??= this.guard.read(cursor.path, () => cursor.atCommittedEnd()) === true;
        return caughtUp;
      });
    } finally {
      caughtUp = false; // The proof belongs to this callback, even if the reader is still attached.
      this.scanning = false;
    }
  }
  private scanCursor(cursor: CodexRolloutCursor): boolean {
    for (let pass = 0; pass < scanChunksPerScan; pass++) {
      const chunk = this.guard.read(cursor.path, () => cursor.readLiveChunk());
      if (!chunk) break; // A contained failure leaves the offset for the next poll.
      if (chunk.text.length > 0) this.lines.emitLines(cursor.path, chunk.text, cursor);
      if (!chunk.canContinueNow) return true;
    }
    return false;
  }

  flush(): void {
    if (this.finished || !this.cursor) return;
    drainToBudget(this.drainContext(), [this.cursor], this.terminalBudget);
  }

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

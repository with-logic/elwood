/**
 * Observe committed Codex transcript items through bounded live reads (§7A, C-API-12).
 * Report content-free drops for lost data and warn when an observed file disappears
 * (§5.7, C-CODEX-23). A file awaiting creation can be observed on the next poll.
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
import { stopTranscriptAfterFailure } from "../../core/transcript/failure-recovery.ts";
import { isValidCodexRolloutPath } from "../../state/codex-rollout.ts";
import { CodexLineEmitter, type CodexTranscriptDelivery } from "./emit.ts";
import type { CodexStartupPrefix, CodexStartupTurn } from "./fresh-turn.ts";
import { CodexTranscriptFsGuard } from "./fs-guard.ts";
import { openCodexRolloutCursor } from "./open-rollout.ts";
import type { CodexRolloutCursor } from "./rollout-cursor.ts";
import type { CodexRolloutBoundary } from "./turn-end.ts";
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
  private cursor: CodexRolloutCursor | undefined;
  private pendingResume: CodexRolloutCursor | undefined;
  private interval: ReturnType<typeof setInterval> | undefined;
  private finished = false;
  private observedStartup = false;
  private readonly readErrors: ReadErrorReporter;
  private readonly guard: CodexTranscriptFsGuard;
  private readonly drops: DropReporter;
  private readonly lines: CodexLineEmitter;
  private readonly onPollError: ((error: unknown) => void) | undefined;
  private readonly terminalBudget: ChunkBudget = newTerminalBudget();
  private readonly scanIntervalMs: number | undefined;
  private readonly now: (() => number) | undefined;

  constructor(
    elwoodSessionId: string,
    emit: CodexTranscriptDelivery,
    notices: CodexTranscriptNotices = {},
  ) {
    this.drops = new DropReporter(elwoodSessionId, notices.onDrop);
    this.readErrors = new ReadErrorReporter(elwoodSessionId, notices.onReadError);
    this.guard = new CodexTranscriptFsGuard(this.readErrors);
    this.lines = new CodexLineEmitter(elwoodSessionId, emit, this.drops);
    this.onPollError = notices.onPollError;
    this.scanIntervalMs = notices.scanIntervalMs;
    this.now = notices.now;
  }

  /** Save a pre-PTY EOF. Publish its appends only once the resumed launch commits. */
  seedResume(cursor: CodexRolloutCursor | undefined): void {
    this.pendingResume = cursor;
  }

  startSeededResume(): void {
    const cursor = this.pendingResume;
    this.pendingResume = undefined;
    if (cursor !== undefined) this.watch(cursor);
  }

  // A new path starts at its current EOF. Same-path observations keep the cursor
  // and update native-session authority, including while a resume awaits launch.
  // A finished watcher ignores every observation.
  observe(
    path: string,
    nativeSessionId?: string,
    isFreshRootSession = false,
    onStartupBoundary?: (boundary: CodexRolloutBoundary) => void,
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
    switch (prefix.kind) {
      case "pending":
        cursor.onStartupBoundary = onStartupBoundary;
        return prefix.turn;
      case "dropped":
        this.drops.emitDrop(path, prefix.drop);
        return prefix.turn;
      case "settled":
        return prefix.turn;
    }
  }

  private watch(cursor: CodexRolloutCursor): void {
    this.cursor = cursor;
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
      stopTranscriptAfterFailure(this, this.onPollError, error);
    }
  }

  // Emit complete records within the per-pass budget, retaining any partial for the next scan.
  scan(): void {
    const cursor = this.cursor;
    if (this.finished || !cursor) return;
    const budget = { chunks: scanChunksPerScan };
    while (budget.chunks > 0) {
      budget.chunks -= 1;
      // The guard distinguishes an absent new file from a removed observed file.
      const chunk = this.guard.read(cursor.path, () => cursor.readLiveChunk());
      if (!chunk) break; // contained FS failure; keep last offset
      if (chunk.text.length > 0) this.lines.emitLines(cursor.path, chunk.text, cursor);
      if (!chunk.canContinueNow) break;
    } // budget exhausted with more to read: the next scan tick resumes here.
    this.drops.flushPass(); // bounded drop delivery: one warning per (path, cause) per scan
  }

  // Drain against a shared terminal budget and report leftover backlog.
  flush(): void {
    if (this.finished || !this.cursor) return;
    drainToBudget(this.drainContext(), [this.cursor], this.terminalBudget);
  }

  // Flush trailing partials and permanently stop, even when the drain throws.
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

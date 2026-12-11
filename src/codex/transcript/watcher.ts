/** Observe bounded live Codex records and the private startup prefix (§7A.4, C-API-12). */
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

const defaultScanIntervalMs = 250;
const scanChunksPerScan = 16;

export class CodexTranscriptWatcher {
  private cursor: CodexRolloutCursor | undefined;
  private pendingResume: CodexRolloutCursor | undefined;
  private interval: ReturnType<typeof setInterval> | undefined;
  private finished = false;
  private observedStartup = false;
  private readonly readErrors: ReadErrorReporter;
  private scanning = false;
  private onStartupScan: (() => void) | undefined;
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
    onStartupScan?: () => void,
  ): CodexStartupTurn | undefined {
    if (this.finished) return;
    const shouldReadStartupPrefix =
      isFreshRootSession && !this.observedStartup && !!nativeSessionId;
    this.observedStartup ||= shouldReadStartupPrefix;
    if (shouldReadStartupPrefix) this.onStartupScan = onStartupScan;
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

  /** Timer-safe scan with terminal recovery on failure. */
  poll(): void {
    try {
      this.scan();
    } catch (error) {
      recoverFromPollError(this, this.onPollError, error);
    }
  }
  get startupRootStarts(): ReadonlySet<string> | undefined {
    return this.cursor?.startupPrefix?.rootStarts;
  }
  startupCaughtUp(): boolean {
    const cursor = this.cursor;
    if (this.scanning || this.finished || !cursor) return false;
    return this.guard.read(cursor.path, () => cursor.atStartupEnd()) === true;
  }

  scan(): void {
    const cursor = this.cursor;
    if (this.finished || !cursor || this.scanning) return;
    this.scanning = true;
    try {
      for (let pass = 0; pass < scanChunksPerScan; pass++) {
        const chunk = this.guard.read(cursor.path, () => cursor.readLiveChunk());
        if (!chunk) break;
        if (chunk.text.length > 0) this.lines.emitLines(cursor.path, chunk.text, cursor);
        if (!chunk.canContinueNow) break;
      }
      this.drops.flushPass();
    } finally {
      this.scanning = false;
    }
    this.onStartupScan?.();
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

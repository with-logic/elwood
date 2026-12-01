/**
 * Follows committed Claude JSONL records with bounded reads and initial prompt recovery.
 * Implements PRD §5.4, C-CLAUDE-15 and C-API-74.
 */

import { outsideStopInput } from "../../core/stop-input.ts";
import type { ChunkBudget, DrainContext } from "../../core/transcript/drain.ts";
import { drainToBudget, newTerminalBudget } from "../../core/transcript/drain.ts";
import { recoverFromPollError } from "../../core/transcript/poll-recovery.ts";
import { TranscriptCursor } from "./cursor.ts";
import { buildDrainContext } from "./drain-context.ts";
import {
  DropReporter,
  ReadErrorReporter,
  type TranscriptDropNotice,
  type TranscriptReadErrorNotice,
} from "./drops.ts";
import { type ClaudeTranscriptEvent, LineEmitter } from "./emit.ts";
import { TranscriptFsGuard } from "./fs-guard.ts";
import { observeTranscriptBaseline } from "./observe-initial.ts";
import type { FinishTaskPromptHook, TaskPromptPublisher } from "./task-prompt-origins.ts";
import type { UserPromptHookEvidence } from "./user-prompt-types.ts";
import type { TranscriptNoticeHandlers } from "./watcher-config.ts";

export type { TranscriptNoticeHandlers } from "./watcher-config.ts";
export type { ClaudeTranscriptEvent, TranscriptDropNotice, TranscriptReadErrorNotice };

const pollMs = 500; // poll cadence: transcript activity is not latency-critical
/** Read passes per scan, shared across ALL cursors (×256 KiB ≈ 4 MiB): a huge delta drains across poll ticks, not one event-loop block (§9.2). */
const scanChunksPerScan = 16;

export class ClaudeTranscriptWatcher {
  private readonly cursors = new Map<string, TranscriptCursor>();
  private interval: ReturnType<typeof setInterval> | undefined;
  private polling = false;
  // A permanent terminal latch: once finished, no scan/emit/observe/poll runs.
  private finished = false;
  // ONE budget shared across every retire() + finish(): terminal work is watcher-bounded (§9.2).
  private readonly terminalBudget: ChunkBudget = newTerminalBudget();
  private readonly drops: DropReporter;
  private readonly guard: TranscriptFsGuard;
  private readonly onPollError: ((error: unknown) => void) | undefined;
  private readonly taskPromptDelivery: (work: () => void) => void;
  private readonly pollIntervalMs: number;
  private readonly lines: LineEmitter;
  private readonly drain: DrainContext<TranscriptCursor>;
  // Test seam for finish() arriving between cursor scans with pending drops.
  private afterScanForTests: (() => void) | undefined;

  setAfterScanForTests(hook: () => void): void {
    this.afterScanForTests = hook;
  }

  constructor(
    elwoodSessionId: string,
    emit: (event: ClaudeTranscriptEvent) => void,
    notices: TranscriptNoticeHandlers = {},
  ) {
    this.drops = new DropReporter(elwoodSessionId, notices.onDrop);
    const readErrors = new ReadErrorReporter(elwoodSessionId, notices.onReadError);
    this.guard = new TranscriptFsGuard(readErrors, () => this.finished);
    this.onPollError = notices.onPollError;
    this.taskPromptDelivery = notices.taskPromptDelivery ?? ((work) => work());
    this.pollIntervalMs = notices.pollIntervalMs ?? pollMs;
    this.lines = new LineEmitter(elwoodSessionId, emit, this.drops, notices.onUsageLimit);
    this.drain = buildDrainContext({
      guard: this.guard,
      lines: this.lines,
      drops: this.drops,
      now: notices.now,
    });
  }

  observe(path: string, recoverTail = false, turnId?: string, agentTranscript = false): void {
    if (this.finished) return;
    const cursor =
      this.cursors.get(path) ?? this.guard.read(path, () => new TranscriptCursor(path));
    if (cursor === undefined) return;
    if (agentTranscript) this.lines.subagentPaths.add(path);
    observeTranscriptBaseline(cursor, turnId, this.lines, this.guard, this.drops);
    if (this.cursors.has(path)) return;
    this.cursors.set(path, cursor);
    if (recoverTail) {
      const tail = this.guard.read(path, () => cursor.baselineTail());
      this.lines.emitLines(path, tail?.text ?? "");
      // Report unread earlier records with one content-free backlog warning (§5.4).
      if (tail?.truncated && tail.droppedBytes > 0) this.drops.drop(path, "unread_backlog");
      this.drops.flushPass(); // deliver this observe's coalesced drops
    }
    this.ensurePolling();
  }
  observeUserPromptHook(evidence: UserPromptHookEvidence): boolean {
    const canRecover = !(this.finished || this.lines.turns.correlationDisabled);
    return this.lines.userPrompts.observeHook(evidence, canRecover);
  }
  /** Returns the post-reply callback for a candidate, or undefined if it must publish now. */
  deferTaskPrompt(
    path: string,
    turnId: string,
    text: string,
    publish: TaskPromptPublisher,
  ): FinishTaskPromptHook | undefined {
    if (
      this.finished ||
      !this.cursors.get(path)?.canVerifyTaskPrompt ||
      this.lines.subagentPaths.has(path)
    )
      return undefined;
    return this.lines.taskPrompts.stage(path, turnId, text, (fromHarness) =>
      this.taskPromptDelivery(() => publish(fromHarness)),
    );
  }

  scan(): void {
    if (this.finished) return;
    const budget = { chunks: scanChunksPerScan };
    for (const cursor of this.cursors.values()) {
      if (budget.chunks <= 0) break; // watcher-wide budget spent; resume next tick
      cursor.runInitialRetry(budget);
      this.scanCursor(cursor, budget);
    }
    this.drops.flushPass(); // bounded drop delivery: one warning per (path, cause) per scan
  }

  // Retire against the shared terminal budget and discard any remaining backlog.
  retire(path: string): void {
    const cursor = this.cursors.get(path);
    if (!cursor || this.finished) return;
    drainToBudget(this.drain, [cursor], this.terminalBudget);
    this.cursors.delete(path);
    this.lines.forget(path);
  }

  pollOnceForTests(): Promise<void> {
    return this.poll(); // test seam: drive one poll pass synchronously
  }

  // An async stat gates every bounded synchronous read (§9.2).
  private async poll(): Promise<void> {
    if (this.polling || this.finished) return;
    this.polling = true;
    try {
      const budget = { chunks: scanChunksPerScan }; // one budget for the whole pass
      for (const cursor of this.cursors.values()) {
        const changed = await this.guard.readAsync(cursor.path, () => cursor.needsScan());
        // Re-check after the await: finish() or retire() may have run mid-stat (§5.4).
        if (this.finished) return;
        if (this.cursors.get(cursor.path) !== cursor) continue;
        if (budget.chunks <= 0) break; // watcher-wide budget spent this tick
        cursor.runInitialRetry(budget);
        if (changed) this.scanCursor(cursor, budget);
        this.afterScanForTests?.(); // test seam: drive finish() between cursors
      }
    } finally {
      // If finish ran while stat was pending, discard diagnostics after terminal:exit.
      if (this.finished) this.drops.discardPass();
      else this.drops.flushPass(); // one warning per (path, cause) per poll
      this.polling = false;
    }
  }

  finish(): void {
    if (this.finished) return;
    this.finished = true;
    try {
      drainToBudget(this.drain, [...this.cursors.values()], this.terminalBudget);
    } finally {
      this.lines.taskPrompts.flush();
      this.lines.userPrompts.clearUnpaired();
      this.lines.subagentPaths.clear();
      this.stop();
    }
  }

  stop(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = undefined;
  }
  private ensurePolling(): void {
    if (this.interval || this.finished) return;
    // A delivery failure reaching the background poll stops the watcher with a contained diagnostic.
    this.interval = outsideStopInput(() =>
      setInterval(() => {
        void this.poll().catch((error) => recoverFromPollError(this, this.onPollError, error));
      }, this.pollIntervalMs),
    );
    this.interval.unref?.();
  }

  // Share the read budget across cursors. Parsing and delivery run outside the FS guard.
  private scanCursor(cursor: TranscriptCursor, budget: ChunkBudget): void {
    while (budget.chunks > 0) {
      budget.chunks -= 1;
      const chunk = this.guard.read(cursor.path, () => cursor.readLiveChunk());
      if (chunk === undefined) return; // contained FS failure; keep last offset
      if (chunk.text.length > 0) this.lines.emitLines(cursor.path, chunk.text, cursor);
      if (!chunk.canContinueNow) return;
    } // budget exhausted with more to read: the next poll tick resumes here.
  }
}

/**
 * Bounded, per-path incremental reader for a Claude transcript JSONL file.
 * Implements PRD §5.4 / §5.7 (C-CLAUDE-15, C-CLAUDE-24). The forward bounded-read core is
 * shared with Codex. Claude adds current-turn replay, a bounded initial prompt
 * lookup against the registered file version, and an async idle gate.
 */

import type { Stats } from "node:fs";
import { stat } from "node:fs/promises";
import { BoundedTranscriptCursor } from "../../core/transcript/cursor.ts";
import { readRange, statIfPresent } from "../../core/transcript/cursor-io.ts";
import type { ChunkBudget } from "../../core/transcript/drain.ts";
import { type BaselinePrompt, scanBaselineTail } from "./baseline.ts";
import { InitialClaudePrompt } from "./initial-prompt.ts";

export type { ChunkRead, TakenLines } from "../../core/transcript/cursor.ts";
export { resetByteReaderForTests, setByteReaderForTests } from "./cursor-io.ts";

const fileIdentity = ({ dev, ino, birthtimeMs }: Stats) => `${dev}:${ino}:${birthtimeMs}`;

/**
 * Forward observation starts at the file's current end. Claude uses the baseline
 * tail to seed native turn identity or replay the current turn. Initial prompt
 * text recovery separately verifies the registered file version.
 */
export class TranscriptCursor extends BoundedTranscriptCursor {
  private readonly initial: InitialClaudePrompt;
  private retryInitial: (() => void) | undefined;
  private transcriptIdentity: string | undefined;
  private transcriptIdentityLost = false;
  private verifiedRead = false;
  private partialHasForwardProof = false;
  constructor(path: string) {
    const registration = statIfPresent(path);
    super(path, { size: registration?.size });
    this.initial = new InitialClaudePrompt(registration);
    this.transcriptIdentity = registration && fileIdentity(registration);
  }

  /** Snapshot a Stop's bytes already on disk. Other passes may advance this cursor. */
  captureStopRead() {
    return this.readThrough(this.liveSize() ?? 0);
  }

  /** A write can only trust EOF from the registered file, including the opened chunks. */
  captureWriteBoundary() {
    const status = this.liveStatus();
    if (this.transcriptIdentityLost) return undefined;
    const end = status?.size ?? 0;
    const read = this.readThrough(end);
    return {
      read: () => {
        const chunk = read();
        return this.transcriptIdentityLost ? undefined : chunk;
      },
      result: (): "complete" | "backlog" | "failed" => {
        const current = this.liveStatus();
        if (this.transcriptIdentityLost) return "failed";
        return this.offset >= end && this.offset === (current?.size ?? 0) ? "complete" : "backlog";
      },
    };
  }

  private readThrough(end: number) {
    let rewindFrom = this.offset > end ? this.offset : undefined;
    return () => {
      // Only apply a captured truncation if another reader hasn't already handled it.
      const size = this.offset === rewindFrom ? end : Math.max(this.offset, end);
      rewindFrom = undefined;
      return this.readChunk(size);
    };
  }

  get canVerifyTaskPrompt(): boolean {
    return !this.transcriptIdentityLost && this.transcriptIdentity !== undefined;
  }

  get lastReadHasTaskProof(): boolean {
    return this.verifiedRead;
  }

  /** Keep proof with the buffered record when its delimiter arrives in a later read. */
  takeObservedLines(text: string) {
    const startsWithUnverifiedBytes = this.hasPendingLine && !this.partialHasForwardProof;
    const batch = this.takeLines(text);
    const isVerifiedForwardRead = this.verifiedRead && !this.lastReadWasReplay;
    // A delimiter ends the old partial. The remaining suffix starts in this read.
    const suffixIncludesUnverifiedPrefix = startsWithUnverifiedBytes && batch.lines.length === 0;
    this.partialHasForwardProof = isVerifiedForwardRead && !suffixIncludesUnverifiedPrefix;
    return { ...batch, startsWithUnverifiedBytes };
  }

  get pendingRecordHasForwardProof(): boolean {
    return this.partialHasForwardProof && this.verifiedRead;
  }

  protected override readRange(start: number, length: number) {
    this.verifiedRead = false;
    return readRange(this.path, start, length, undefined, (status) => {
      this.recordIdentity(status);
      this.verifiedRead = !this.transcriptIdentityLost;
    });
  }

  protected override liveStatus(): Stats | undefined {
    const status = super.liveStatus();
    if (status) this.recordIdentity(status);
    return status;
  }

  private recordIdentity(status: Stats): void {
    const observed = fileIdentity(status);
    this.transcriptIdentity ??= observed;
    this.transcriptIdentityLost ||= observed !== this.transcriptIdentity;
  }

  takeLatestInitialPrompt(pendingToken: object) {
    return this.initial.take(this.path, pendingToken);
  }

  recordInitialLookupReadFailure(pendingToken: object): void {
    this.initial.recordAttempt(pendingToken);
  }

  scheduleInitialRetry(retry: () => void): void {
    this.retryInitial ??= retry;
  }

  runInitialRetry(budget: ChunkBudget): void {
    const retry = this.retryInitial;
    if (!retry) return;
    this.retryInitial = undefined;
    budget.chunks -= 1;
    retry();
  }

  /** Read only within the EOF baseline; callers contain filesystem failures with the guard. */
  baselinePrompt(): BaselinePrompt | undefined {
    return scanBaselineTail(this.path, this.offset).prompt;
  }

  // The current (final) turn already on disk (the Stop-first edge). Delegates to
  // the bounded backward scan (`scanBaselineTail`). A scan limit or unreadable
  // seam leaves `truncated` and the unrecovered byte count even when complete
  // later records can still be recovered (§5.4, C-CLAUDE-15).
  // Sized under the existence policy: a file not created yet has no tail, and one removed
  // after it existed throws for the fs guard rather than reading as empty (C-CLAUDE-24).
  baselineTail(): { text: string; truncated: boolean; droppedBytes: number } {
    const size = this.liveSize() ?? 0;
    const tail = scanBaselineTail(this.path, size);
    return {
      text: tail.lines.join("\n"),
      truncated: tail.truncated,
      droppedBytes: tail.unrecoveredBytes,
    };
  }

  // True when the file changed size (grew OR truncated) since the last read, via
  // an ASYNC stat so an idle poll does no sync fs work on the loop (§9.2). A file not
  // created yet has nothing to scan; any other failure, including ENOENT after the file
  // existed, rejects so the fs guard reports it.
  async needsScan(): Promise<boolean> {
    try {
      const status = await stat(this.path);
      this.recordIdentity(status);
      return this.sawSize(status.size) !== this.offset;
    } catch (error) {
      this.rethrowUnlessUncreated(error);
      return false;
    }
  }
}

/** Safely read one native Codex rollout and distinguish current records from public history (§7A.4). */
import { type BigIntStats, lstatSync } from "node:fs";
import { errnoCode } from "../../core/errors.ts";
import { BoundedTranscriptCursor, type ChunkRead } from "../../core/transcript/cursor.ts";
import {
  type RangeRead,
  readBytes,
  readRange,
  readTranscriptBytes,
} from "../../core/transcript/cursor-io.ts";
import {
  type FileIdentity,
  requireOwnedRollout,
  requireRolloutIdentity,
  staleRollout,
  withOwnedRollout,
} from "./owned-rollout.ts";
import { matchesRolloutHeader } from "./rollout-header.ts";

export function openCodexRolloutCursor(path: string, nativeSessionId?: string): CodexRolloutCursor {
  try {
    return withOwnedRollout(
      path,
      (_fd, stat) => new CodexRolloutCursor(path, stat, nativeSessionId),
    );
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") throw error;
    return new CodexRolloutCursor(path, undefined, nativeSessionId);
  }
}

export class CodexRolloutCursor extends BoundedTranscriptCursor {
  readonly nativeSessionId: string | undefined;
  private identity: FileIdentity | undefined;
  private readonly resumed: boolean;
  private retired = false;
  private firstRead = true;
  private partialVerified = true;
  private chunkVerified = false;

  constructor(
    path: string,
    stat: BigIntStats | undefined,
    nativeSessionId?: string,
    resumed = false,
  ) {
    super(path, { size: stat === undefined ? undefined : Number(stat.size) });
    this.identity = stat;
    this.nativeSessionId = nativeSessionId;
    this.resumed = resumed;
  }

  override readLiveChunk(): ChunkRead {
    return this.readOrRetire(() => super.readLiveChunk());
  }

  private readOrRetire<T>(read: () => T): T {
    try {
      return read();
    } catch (error) {
      const code = errnoCode(error);
      const lostFile = code === "ESTALE" || code === "ELOOP";
      if (lostFile) {
        this.retired = true;
        this.drainPending();
      }
      throw error;
    }
  }

  protected override liveSize(): number | undefined {
    if (this.retired) return undefined;
    try {
      // An idle poll checks metadata without opening the file. Every byte read rechecks its fd.
      const stat = lstatSync(this.path, { bigint: true });
      requireOwnedRollout(stat);
      this.checkFile(stat);
      return this.sawSize(Number(stat.size));
    } catch (error) {
      this.rethrowUnlessUncreated(error);
      return undefined;
    }
  }

  protected override readRange(start: number, length: number): RangeRead {
    const read = withOwnedRollout(this.path, (fd, stat) => {
      this.checkFile(stat);
      const verified =
        !!this.nativeSessionId && matchesRolloutHeader(fd, Number(stat.size), this.nativeSessionId);
      // The initial EOF may fall inside a record. Its suffix cannot establish a new native event.
      const startsLine =
        !this.firstRead || start === 0 || readTranscriptBytes(fd, start - 1, 1)[0] === 10;
      const range = readRange(this.path, start, length, (path, from, bytes) =>
        readBytes(path, from, bytes, undefined, fd),
      );
      return { range, verified, startsLine };
    });
    // Commit authority only after successful descriptor cleanup, together with the caller's offset.
    if (this.firstRead) this.partialVerified = read.startsLine;
    this.firstRead = false;
    this.chunkVerified = read.verified;
    return read.range;
  }

  /** A buffered line may start in replay or in a chunk with an unverified header. */
  lineAuthority(text: string): { first: boolean; following: boolean } {
    const following = this.chunkVerified && !this.lastReadWasReplay;
    const first = this.partialVerified && following;
    this.partialVerified = text.endsWith("\n") || (text.includes("\n") ? following : first);
    return { first, following };
  }

  override remainingBytes(): number {
    const size = this.readOrRetire(() => this.liveSize());
    return Math.max(0, (size ?? 0) - this.offset);
  }

  private checkFile(stat: BigIntStats): void {
    this.identity ??= stat;
    requireRolloutIdentity(stat, this.identity);
    if (this.resumed && stat.size < this.offset) throw staleRollout();
  }
}

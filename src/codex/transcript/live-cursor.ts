/** Keep live turn evidence bound to bytes read from the same private rollout file (§7A.3). */
import { type BigIntStats, lstatSync } from "node:fs";
import { errnoCode } from "../../core/errors.ts";
import { BoundedTranscriptCursor, type ChunkRead } from "../../core/transcript/cursor.ts";
import { type RangeRead, readBytes, readRange } from "../../core/transcript/cursor-io.ts";
import {
  type FileIdentity,
  requireOwnedRollout,
  requireRolloutIdentity,
  withOwnedRollout,
} from "./owned-rollout.ts";
import { readCodexRolloutHeader } from "./session-header.ts";

export class CodexLiveCursor extends BoundedTranscriptCursor {
  private identity: FileIdentity | undefined;
  private publicOnly: boolean;
  private pendingNativeSessionId: string | undefined;
  private readonly nativeSessionId: string | undefined;
  onReadError?: (error: unknown) => void;
  onHeaderDrop?: (cause: "unparseable" | "session_mismatch") => void;

  constructor(
    path: string,
    size: number | undefined,
    identity: FileIdentity | undefined,
    session?: { nativeSessionId: string; headerPending: boolean },
  ) {
    super(path, { size });
    this.identity = identity;
    this.pendingNativeSessionId = session?.headerPending ? session.nativeSessionId : undefined;
    this.nativeSessionId = session?.nativeSessionId;
    this.publicOnly = size !== undefined && !identity;
  }

  /** An absent rollout can still acquire an identity. A rejected file stays public-only. */
  get rejectedForBoundaries(): boolean {
    return this.publicOnly;
  }

  get verified(): boolean {
    return (
      !this.publicOnly &&
      this.identity !== undefined &&
      this.nativeSessionId !== undefined &&
      this.pendingNativeSessionId === undefined
    );
  }

  override readLiveChunk(): ChunkRead {
    try {
      return super.readLiveChunk();
    } catch (error) {
      const code = errnoCode(error);
      const isRolloutIdentityFailure = code === "ESTALE" || code === "ELOOP";
      if (this.publicOnly || !isRolloutIdentityFailure) throw error;
      // Retire authority before reporting: a warning listener can synchronously poll or finish.
      this.publicOnly = true;
      this.onReadError?.(error);
      return super.readLiveChunk();
    }
  }

  protected override liveSize(): number | undefined {
    if (this.publicOnly) return super.liveSize();
    try {
      // A no-follow metadata check detects replacement even at unchanged EOF.
      // Bytes always come from a descriptor checked again in readRange.
      const stat = lstatSync(this.path, { bigint: true });
      requireOwnedRollout(stat);
      this.bindFile(stat);
      if (stat.size < this.offset) this.pendingNativeSessionId = this.nativeSessionId;
      return this.sawSize(Number(stat.size));
    } catch (error) {
      this.rethrowUnlessUncreated(error);
      return undefined;
    }
  }

  protected override readRange(start: number, length: number): RangeRead {
    if (this.publicOnly) return super.readRange(start, length);
    // The parent commits its offset only once the descriptor closes and this call returns.
    return withOwnedRollout(this.path, (fd, stat) => {
      this.bindFile(stat);
      if (this.pendingNativeSessionId !== undefined) {
        const header = readCodexRolloutHeader(fd, Number(stat.size), this.pendingNativeSessionId);
        if (header === "match") this.pendingNativeSessionId = undefined;
        else if (header !== "pending") {
          this.publicOnly = true;
          this.onHeaderDrop?.(header);
        }
      }
      return readRange(this.path, start, length, (path, from, bytes) =>
        readBytes(path, from, bytes, undefined, fd),
      );
    });
  }

  private bindFile(stat: BigIntStats): void {
    this.identity ??= stat;
    requireRolloutIdentity(stat, this.identity);
  }
}

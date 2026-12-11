/** Keep live turn evidence bound to bytes read from the same private rollout file (§7A.3). */
import type { BigIntStats } from "node:fs";
import { errnoCode } from "../../core/errors.ts";
import { BoundedTranscriptCursor, type ChunkRead } from "../../core/transcript/cursor.ts";
import { type RangeRead, readBytes, readRange } from "../../core/transcript/cursor-io.ts";
import { withOwnedRollout } from "./resume-cursor.ts";

type FileIdentity = Pick<BigIntStats, "dev" | "ino">;

export class CodexLiveCursor extends BoundedTranscriptCursor {
  private identity: FileIdentity | undefined;
  private publicOnly: boolean;
  private descriptor: number | undefined;

  constructor(path: string, size: number | undefined, identity: FileIdentity | undefined) {
    super(path, { size });
    this.identity = identity;
    this.publicOnly = size !== undefined && !identity;
  }

  /** An absent rollout can still acquire an identity. A rejected file stays public-only. */
  get rejectedForBoundaries(): boolean {
    return this.publicOnly;
  }

  get verified(): boolean {
    return !this.publicOnly && this.identity !== undefined;
  }

  override readLiveChunk(): ChunkRead {
    if (!this.publicOnly) {
      try {
        const chunk = withOwnedRollout(this.path, (fd, stat) => {
          this.identity ??= stat;
          if (this.identity.dev !== stat.dev || this.identity.ino !== stat.ino) return undefined;
          this.descriptor = fd;
          try {
            return this.readChunk(this.sawSize(Number(stat.size)));
          } finally {
            this.descriptor = undefined;
          }
        });
        if (chunk) return chunk;
      } catch (error) {
        const code = errnoCode(error);
        if (code !== "ESTALE" && code !== "ELOOP") {
          this.rethrowUnlessUncreated(error);
          return { text: "", canContinueNow: false };
        }
      }
      // A changed file or one writable by others remains observable as public activity.
      // Permanently retire its boundary authority, including any buffered partial record.
      this.publicOnly = true;
    }
    return super.readLiveChunk();
  }

  protected override readRange(start: number, length: number): RangeRead {
    const fd = this.descriptor;
    if (fd === undefined) return super.readRange(start, length);
    return readRange(this.path, start, length, (path, from, bytes) =>
      readBytes(path, from, bytes, undefined, fd),
    );
  }
}

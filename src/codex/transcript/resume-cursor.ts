/** Verify the saved rollout and anchor forward observation at its pre-launch EOF (C-STATE-15). */
import type { BigIntStats } from "node:fs";
import { BoundedTranscriptCursor } from "../../core/transcript/cursor.ts";
import { type RangeRead, readRange, readTranscriptBytes } from "../../core/transcript/cursor-io.ts";
import {
  type FileIdentity,
  requireRolloutIdentity,
  staleRollout,
  withOwnedRollout,
} from "./owned-rollout.ts";
import { type CodexResumeModelRead, readCodexResumeModel } from "./resume-model.ts";
import { readCodexRolloutHeader } from "./session-header.ts";

/** Verify the first session_meta ID and baseline the rollout at its pre-launch EOF.
 * Missing, unsafe, or mismatched rollout identity returns undefined for hook-based discovery.
 * With includeModel, a verified cursor also carries a model when its bounded tail supplies one.
 * Missing or failed model evidence leaves model undefined. A failed read sets modelReadFailed. */
export function seedCodexResumeCursor(
  path: string,
  nativeSessionId: string,
  includeModel = false,
): CodexResumeCursor | undefined {
  try {
    return withOwnedRollout(path, (fd, stat) => {
      if (readCodexRolloutHeader(fd, Number(stat.size), nativeSessionId) !== "match")
        return undefined;
      const modelRead = includeModel ? readCodexResumeModel(fd, Number(stat.size)) : undefined;
      return new CodexResumeCursor(path, stat, modelRead);
    });
  } catch {
    return undefined;
  }
}

export class CodexResumeCursor extends BoundedTranscriptCursor {
  private readonly identity: FileIdentity;
  readonly model: string | undefined;
  readonly modelReadFailed: boolean;

  constructor(path: string, stat: BigIntStats, modelRead: CodexResumeModelRead | undefined) {
    super(path, { size: Number(stat.size) });
    this.identity = { dev: stat.dev, ino: stat.ino };
    this.model = modelRead?.model;
    this.modelReadFailed = modelRead?.failed === true;
  }

  protected override liveSize(): number {
    return this.withVerifiedFile((_fd, size) => size);
  }

  protected override readRange(start: number, length: number): RangeRead {
    return readRange(this.path, start, length, (_path, from, bytes) =>
      this.withVerifiedFile((fd) => readTranscriptBytes(fd, from, bytes)),
    );
  }

  override remainingBytes(): number {
    return this.liveSize() - this.offset;
  }

  private withVerifiedFile<T extends number | Buffer>(use: (fd: number, size: number) => T): T {
    return withOwnedRollout(this.path, (fd, stat) => {
      // A saved locator authorizes appends to this file. A replacement or truncation must
      // not turn that authority into replay of older content.
      requireRolloutIdentity(stat, this.identity);
      if (stat.size < this.offset) throw staleRollout();
      return use(fd, Number(stat.size));
    });
  }
}

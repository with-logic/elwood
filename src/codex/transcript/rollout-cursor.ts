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
  requireOwnedTranscript,
  requireTranscriptIdentity,
  staleTranscript,
  withOwnedTranscript,
} from "../../core/transcript/owned-cursor.ts";
import {
  type CodexStartupPrefix,
  type CodexStartupTail,
  readCodexStartupPrefix,
} from "./fresh-turn.ts";
import { CodexRolloutHeader } from "./rollout-header.ts";
import type { CodexRolloutBoundary } from "./turn-end.ts";

export class CodexRolloutCursor extends BoundedTranscriptCursor {
  // A conflicting explicit ID permanently withholds private evidence for this attachment.
  private nativeSessionId: string | undefined | null;
  private verifiedFrom = 0;
  private identity: FileIdentity | undefined;
  startupPrefix: CodexStartupPrefix | undefined;
  private startupTail: CodexStartupTail | undefined;
  onStartupBoundary: ((boundary: CodexRolloutBoundary) => void) | undefined;
  private completedTail: CodexRolloutBoundary | "unparseable" | undefined;
  private rewound = false;
  private readonly resumed: boolean;
  private header: CodexRolloutHeader | undefined;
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
  initializeStartup(fd: number, size: number, nativeSessionId: string): CodexStartupPrefix {
    const prefix = readCodexStartupPrefix(fd, size, nativeSessionId);
    this.startupPrefix = prefix;
    this.startupTail = prefix.kind === "pending" ? prefix.tail : undefined;
    return prefix;
  }
  promotedStartup(nativeSessionId: string): CodexStartupPrefix | undefined {
    if (this.resumed) return undefined;
    if (this.retired || this.rewound || this.nativeSessionId !== nativeSessionId)
      return { kind: "settled", turn: { state: "hold" } };
    try {
      return this.readOrRetire(() =>
        withOwnedTranscript(this.path, (fd, stat) => {
          this.checkFile(stat);
          if (this.rewound) return { kind: "settled", turn: { state: "hold" } };
          this.verifiedFrom = this.sawSize(Number(stat.size));
          return this.initializeStartup(fd, this.verifiedFrom, nativeSessionId);
        }),
      );
    } catch (error) {
      this.rethrowUnlessUncreated(error);
      return undefined;
    }
  }
  /** Promote the bound file in place. Bytes already present still belong to public observation. */
  observeSession(nativeSessionId: string | undefined): void {
    if (nativeSessionId === undefined || nativeSessionId === this.nativeSessionId) return;
    if (this.nativeSessionId !== undefined) {
      this.nativeSessionId = null;
      return;
    }
    this.verifiedFrom = this.readOrRetire(() => this.liveSize()) ?? 0;
    this.nativeSessionId = nativeSessionId;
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
      requireOwnedTranscript(stat);
      this.checkFile(stat);
      const size = Number(stat.size);
      this.verifiedFrom = Math.min(this.verifiedFrom, size);
      return this.sawSize(size);
    } catch (error) {
      this.rethrowUnlessUncreated(error);
      return undefined;
    }
  }
  protected override readRange(start: number, length: number): RangeRead {
    const read = withOwnedTranscript(this.path, (fd, stat) => {
      this.checkFile(stat);
      // Truncation between lstat and open invalidates the offset and any buffered partial.
      if (stat.size < start + length) throw staleTranscript();
      const publicPrefix = this.verifiedFrom - start;
      const verified = publicPrefix <= 0 && this.matchesSessionHeader(fd, Number(stat.size));
      // The initial EOF may fall inside a record. Its suffix cannot establish a new native event.
      const startsLine =
        !this.firstRead || start === 0 || readTranscriptBytes(fd, start - 1, 1)[0] === 10;
      const range = readRange(this.path, start, length, (path, from, bytes) => {
        const data = readBytes(path, from, bytes, undefined, fd);
        // End a pre-promotion chunk at the first complete line after its boundary.
        if (publicPrefix > 0 && publicPrefix <= data.length) {
          const newline = data.indexOf(10, publicPrefix - 1);
          if (newline !== -1) return data.subarray(0, newline + 1);
        }
        return data;
      });
      const tail = this.startupTail?.resolve(fd, start + range.bytes, range.text, () =>
        this.matchesSessionHeader(fd, Number(stat.size)),
      );
      return { range, verified, startsLine, tail };
    });
    // Commit authority only after successful descriptor cleanup, together with the caller's offset.
    if (this.firstRead) this.partialVerified = read.startsLine;
    if (read.tail !== undefined) {
      this.startupTail = undefined;
      this.completedTail = read.tail ?? undefined;
    }
    this.firstRead = false;
    this.chunkVerified = read.verified;
    return read.range;
  }
  /** A buffered line may start in replay or in a chunk with an unverified header. */
  lineAuthority(text: string) {
    const boundary = this.completedTail;
    this.completedTail = undefined;
    const following = this.chunkVerified && !this.lastReadWasReplay;
    const first = this.partialVerified && following;
    this.partialVerified = text.endsWith("\n") || (text.includes("\n") ? following : first);
    const malformed = boundary === "unparseable";
    if (boundary && !malformed) this.onStartupBoundary?.(boundary);
    return { first, following, malformed };
  }
  /** Recheck the descriptor after record delivery, when a listener may have appended data. */
  atCommittedEnd(): boolean {
    if (this.retired || this.offset === 0) return false;
    return this.readOrRetire(() =>
      withOwnedTranscript(this.path, (fd, stat) => {
        this.checkFile(stat);
        return (
          stat.size === BigInt(this.offset) &&
          this.matchesSessionHeader(fd, this.offset) &&
          readTranscriptBytes(fd, this.offset - 1, 1)[0] === 10
        );
      }),
    );
  }
  override remainingBytes(): number {
    const size = this.readOrRetire(() => this.liveSize());
    return Math.max(0, (size ?? 0) - this.offset);
  }
  matchesSessionHeader(fd: number, size: number): boolean {
    if (!this.nativeSessionId) return false;
    this.header ??= new CodexRolloutHeader();
    return this.header.matches(fd, size, this.nativeSessionId);
  }
  private checkFile(stat: BigIntStats): void {
    if (this.startupTail && stat.size < this.startupTail.attachmentEofOffsetBytes)
      this.startupTail = undefined;
    this.identity ??= stat;
    requireTranscriptIdentity(stat, this.identity);
    // A saved locator authorizes only appends beyond the pre-launch EOF. Rewinding would replay history.
    if (stat.size < this.offset) {
      if (this.resumed) throw staleTranscript();
      this.rewound = true;
      this.startupTail = undefined;
    }
  }
}

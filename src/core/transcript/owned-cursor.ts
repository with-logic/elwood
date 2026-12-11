/** An append-only cursor pinned to an owned native transcript file (PRD §5.3, C-API-24, C-STATE-15). */
import { type BigIntStats, closeSync, constants, fstatSync, openSync } from "node:fs";
import { isRecord } from "../predicates.ts";
import { BoundedTranscriptCursor } from "./cursor.ts";
import { type RangeRead, readRange, readTranscriptBytes } from "./cursor-io.ts";

const groupOrOtherWriteBits = 0o022n;
export type FileIdentity = Readonly<Pick<BigIntStats, "dev" | "ino">>;

export class OwnedTranscriptCursor extends BoundedTranscriptCursor {
  private readonly identity: FileIdentity;

  private readonly matchesHeader: ((fd: number, size: number) => boolean) | undefined;

  constructor(
    path: string,
    stat: BigIntStats,
    startAt = Number(stat.size),
    matchesHeader?: (fd: number, size: number) => boolean,
  ) {
    super(path, { size: startAt });
    this.identity = { dev: stat.dev, ino: stat.ino };
    this.matchesHeader = matchesHeader;
  }

  /** Only complete records begun after this call can confirm a setting change. */
  appendedRecords(sinceTimestampMs: number) {
    let skipBaselineRow = !this.atRecordBoundary();
    let partial = false;
    return () => {
      let { text } = this.readLiveChunk();
      if (skipBaselineRow) {
        const end = text.indexOf("\n");
        if (end < 0) return { records: [], pending: this.remainingBytes() > 0 };
        skipBaselineRow = false;
        text = text.slice(end + 1);
      }
      if (text.length > 0) partial = !text.endsWith("\n");
      const { lines } = this.takeLines(text);
      const records: Record<string, unknown>[] = [];
      for (const line of lines) {
        try {
          const row: unknown = JSON.parse(line);
          if (
            isRecord(row) &&
            typeof row["timestamp"] === "string" &&
            Date.parse(row["timestamp"]) >= sinceTimestampMs
          )
            records.push(row);
        } catch {
          // A malformed line cannot establish the applied model or effort.
        }
      }
      // A split UTF-8 character or a second bounded chunk may contain a later decision.
      return { records, pending: partial || this.remainingBytes() > 0 };
    };
  }

  /** Only records that start after the apply key can confirm its result. */
  private atRecordBoundary(): boolean {
    return (
      this.offset === 0 ||
      this.withVerifiedFile((fd) => readTranscriptBytes(fd, this.offset - 1, 1)[0] === 0x0a)
    );
  }

  protected override liveSize(): number {
    return this.withVerifiedFile((_fd, size) => size);
  }

  protected override readRange(start: number, length: number): RangeRead {
    return readRange(this.path, start, length, (_path, from, bytes) =>
      this.withVerifiedFile((fd) => readTranscriptBytes(fd, from, bytes), from + bytes),
    );
  }

  override remainingBytes(): number {
    return this.liveSize() - this.offset;
  }

  private withVerifiedFile<T>(
    use: (fd: number, size: number) => Exclude<T, PromiseLike<unknown>>,
    minimumSize = this.offset,
  ): T {
    return withOwnedTranscript<T>(this.path, (fd, stat) => {
      // The baseline authorizes appends to this file. A replacement or truncation must
      // not turn that authority into replay of older content.
      requireTranscriptIdentity(stat, this.identity);
      if (stat.size < minimumSize) throw staleTranscript();
      if (this.matchesHeader && !this.matchesHeader(fd, Number(stat.size))) throw staleTranscript();
      return use(fd, Number(stat.size));
    });
  }
}

/** The descriptor is valid only for the synchronous duration of use. */
export function withOwnedTranscript<T>(
  path: string,
  use: (fd: number, stat: BigIntStats) => Exclude<T, PromiseLike<unknown>>,
): T {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd, { bigint: true });
    requireOwnedTranscript(stat);
    return use(fd, stat);
  } finally {
    closeSync(fd);
  }
}

export function requireOwnedTranscript(stat: BigIntStats): void {
  const ownedByCurrentUser = Number(stat.uid) === process.getuid?.();
  const writableByOthers = (stat.mode & groupOrOtherWriteBits) !== 0n;
  if (!(stat.isFile() && ownedByCurrentUser) || writableByOthers) throw staleTranscript();
}

export function requireTranscriptIdentity(stat: BigIntStats, identity: FileIdentity): void {
  if (stat.dev !== identity.dev || stat.ino !== identity.ino) throw staleTranscript();
}

export function staleTranscript(): Error {
  return Object.assign(new Error("The verified native transcript is no longer available."), {
    code: "ESTALE",
  });
}

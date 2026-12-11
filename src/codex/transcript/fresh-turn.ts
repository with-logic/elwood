/** Observe the root turn before Codex's lazy startup hook, without publishing committed history (§7A.4). */
import { hash } from "node:crypto";
import { readTranscriptBytes } from "../../core/transcript/cursor-io.ts";
import { staleTranscript } from "../../core/transcript/owned-cursor.ts";
import { type CodexRolloutBoundary, codexRolloutBoundary } from "./rollout-boundary.ts";
import { classifyCodexPrefixHeader } from "./rollout-header.ts";

export type CodexStartupTurn =
  | { readonly state: "clear" }
  | { readonly state: "hold" }
  | { readonly state: "open"; readonly turnId: string }
  | { readonly state: "ended"; readonly turnId: string };

/** `kind` describes the prefix read and any remaining tail. `turn` describes its private
 * readiness evidence. A settled read with no complete header still holds startup. */
export type CodexStartupPrefix =
  | {
      readonly kind: "settled";
      readonly turn: CodexStartupTurn;
      readonly boundaries?: readonly CodexRolloutBoundary[];
    }
  | {
      readonly kind: "pending";
      readonly turn: Extract<CodexStartupTurn, { state: "hold" | "open" }>;
      readonly tail: CodexStartupTail;
      readonly boundaries: readonly CodexRolloutBoundary[];
    }
  | {
      readonly kind: "dropped";
      readonly turn: { readonly state: "hold" };
      readonly drop: "unparseable" | "unread_backlog";
    };

/** Keep duplicate starts, replace the open root on a different start, and close only the matching root. */
export function applyBoundary(
  turn: CodexStartupTurn,
  boundary: CodexRolloutBoundary,
): CodexStartupTurn {
  switch (boundary.phase) {
    case "start":
      return turn.state === "open" && turn.turnId === boundary.turnId
        ? turn
        : { state: "open", turnId: boundary.turnId };
    case "end":
      return turn.state === "open" && turn.turnId === boundary.turnId
        ? { state: "ended", turnId: boundary.turnId }
        : turn;
  }
}

// The recorded startup prefixes are under 82 KiB. Never synchronously read unbounded history.
const maxFreshBytes = 1024 * 1024;
const maxStartupRoots = 64;
const hold = { state: "hold" } as const;
export function readCodexStartupPrefix(
  fd: number,
  prefixSizeBytes: number,
  nativeSessionId: string,
): CodexStartupPrefix {
  if (prefixSizeBytes > maxFreshBytes)
    return { kind: "dropped", turn: hold, drop: "unread_backlog" };
  const bytes = readTranscriptBytes(fd, 0, prefixSizeBytes);
  if (bytes.length !== prefixSizeBytes) throw staleTranscript();
  const committed = bytes.lastIndexOf(10) + 1;
  if (!committed) return { kind: "settled", turn: hold };
  switch (classifyCodexPrefixHeader(bytes, nativeSessionId)) {
    case "foreign":
      return { kind: "settled", turn: hold };
    case "invalid":
      return { kind: "dropped", turn: hold, drop: "unparseable" };
    case "matched":
      return readVerifiedStartupPrefix(bytes, committed);
  }
}

function readVerifiedStartupPrefix(bytes: Buffer, committed: number): CodexStartupPrefix {
  let turn: CodexStartupTurn = { state: "clear" };
  const starts = new Set<string>();
  const boundaries: CodexRolloutBoundary[] = [];
  const records = bytes.toString("utf8", bytes.indexOf(10) + 1, committed);
  for (const line of records.split("\n")) {
    if (!line.trim()) continue;
    try {
      const boundary = codexRolloutBoundary(JSON.parse(line));
      if (!boundary) continue;
      if (boundary.phase === "start") {
        if (starts.has(boundary.turnId)) continue;
        if (starts.size === maxStartupRoots)
          return { kind: "dropped", turn: hold, drop: "unread_backlog" };
        starts.add(boundary.turnId);
      }
      const next = applyBoundary(turn, boundary);
      if (next !== turn) boundaries.push(boundary);
      turn = next;
    } catch {
      return { kind: "dropped", turn: hold, drop: "unparseable" };
    }
  }
  if (committed < bytes.length)
    return {
      kind: "pending",
      turn: turn.state === "open" ? turn : hold,
      tail: new CodexStartupTail(committed, bytes.subarray(committed)),
      boundaries,
    };
  return { kind: "settled", turn, boundaries };
}

/** One incomplete startup line can later become a private status boundary. The public
 * cursor keeps its original EOF, including its ordinary handling of a partial suffix. */
export class CodexStartupTail {
  private readonly partialStartOffsetBytes: number;
  readonly attachmentEofOffsetBytes: number;
  private readonly originalDigest: string;
  constructor(partialStartOffsetBytes: number, original: Buffer) {
    this.partialStartOffsetBytes = partialStartOffsetBytes;
    this.attachmentEofOffsetBytes = partialStartOffsetBytes + original.length;
    this.originalDigest = hash("sha256", original);
  }

  /** Undefined waits for more bytes, null discards this tail, "unparseable" reports a
   * content-free drop, and a verified boundary goes to the private startup callback. */
  resolve(
    fd: number,
    readEndOffsetBytes: number,
    text: string,
    matchesHeader: () => boolean,
  ): CodexRolloutBoundary | "unparseable" | null | undefined {
    if (readEndOffsetBytes <= this.attachmentEofOffsetBytes || !text.includes("\n"))
      return undefined;
    const length = Math.min(maxFreshBytes, readEndOffsetBytes - this.partialStartOffsetBytes) + 1;
    const bytes = readTranscriptBytes(fd, this.partialStartOffsetBytes - 1, length);
    if (bytes.length !== length) throw staleTranscript();
    if (bytes[0] !== 10) return null;
    const newline = bytes.indexOf(10, 1);
    if (newline < 0) return length - 1 === maxFreshBytes ? null : undefined;
    const originalLength = this.attachmentEofOffsetBytes - this.partialStartOffsetBytes;
    if (newline - 1 < originalLength || !matchesHeader()) return null;
    const original = bytes.subarray(1, 1 + originalLength);
    if (hash("sha256", original) !== this.originalDigest) return null;
    try {
      return codexRolloutBoundary(JSON.parse(bytes.toString("utf8", 1, newline))) ?? null;
    } catch {
      return "unparseable";
    }
  }
}

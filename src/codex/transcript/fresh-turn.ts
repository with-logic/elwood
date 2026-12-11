/** Observe the root turn before Codex's lazy startup hook, without publishing committed history (§7A.3). */
import { hash } from "node:crypto";
import { readTranscriptBytes } from "../../core/transcript/cursor-io.ts";
import { staleTranscript } from "../../core/transcript/owned-cursor.ts";
import { matchesCodexPrefixHeader } from "./rollout-header.ts";
import { type CodexRolloutBoundary, codexRolloutBoundary } from "./turn-end.ts";

export type CodexStartupTurn =
  | { readonly state: "clear" | "hold" }
  | { readonly state: "open" | "ended"; readonly turnId: string };

export type CodexStartupPrefix = {
  readonly turn: CodexStartupTurn;
  readonly tail?: CodexStartupTail;
  readonly drop?: "unparseable" | "unread_backlog";
};

// The recorded startup prefixes are under 82 KiB. Never synchronously read unbounded history.
const maxFreshBytes = 1024 * 1024;
export function readCodexStartupPrefix(fd: number, size: number, id: string): CodexStartupPrefix {
  const hold = { state: "hold" } as const;
  if (size > maxFreshBytes) return { turn: hold, drop: "unread_backlog" };
  const bytes = readTranscriptBytes(fd, 0, size);
  if (bytes.length !== size) throw staleTranscript();
  const committed = bytes.lastIndexOf(10) + 1;
  if (!committed) return { turn: hold };
  if (!matchesCodexPrefixHeader(bytes, id)) return { turn: hold, drop: "unparseable" };
  let turn: CodexStartupTurn = { state: "clear" };
  const records = bytes.toString("utf8", bytes.indexOf(10) + 1, committed);
  for (const line of records.split("\n")) {
    if (!line.trim()) continue;
    try {
      const boundary = codexRolloutBoundary(JSON.parse(line));
      if (!boundary) continue;
      if (boundary.type === "task_started") turn = { state: "open", turnId: boundary.turnId };
      else if (turn.state === "open" && turn.turnId === boundary.turnId)
        turn = { state: "ended", turnId: boundary.turnId };
    } catch {
      return { turn: hold, drop: "unparseable" };
    }
  }
  if (committed < size)
    return {
      turn: turn.state === "open" ? turn : hold,
      tail: new CodexStartupTail(committed, bytes.subarray(committed)),
    };
  return { turn };
}

/** One incomplete startup line can later become a private status boundary. The public
 * cursor keeps its original EOF, including its ordinary handling of a partial suffix. */
export class CodexStartupTail {
  private readonly from: number;
  readonly eof: number;
  private readonly originalDigest: string;
  constructor(from: number, original: Buffer) {
    this.from = from;
    this.eof = from + original.length;
    this.originalDigest = hash("sha256", original);
  }

  resolve(
    fd: number,
    end: number,
    text: string,
    matchesHeader: () => boolean,
  ): CodexRolloutBoundary | "unparseable" | null | undefined {
    if (end <= this.eof || !text.includes("\n")) return undefined;
    const length = Math.min(maxFreshBytes, end - this.from) + 1;
    const bytes = readTranscriptBytes(fd, this.from - 1, length);
    if (bytes.length !== length) throw staleTranscript();
    if (bytes[0] !== 10) return null;
    const newline = bytes.indexOf(10, 1);
    if (newline < 0) return length - 1 === maxFreshBytes ? null : undefined;
    if (newline - 1 < this.eof - this.from || !matchesHeader()) return null;
    const original = bytes.subarray(1, 1 + this.eof - this.from);
    if (hash("sha256", original) !== this.originalDigest) return null;
    try {
      return codexRolloutBoundary(JSON.parse(bytes.toString("utf8", 1, newline))) ?? null;
    } catch {
      return "unparseable";
    }
  }
}

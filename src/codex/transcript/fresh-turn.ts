/** Recover the first open turn before Codex's lazy SessionStart, without publishing history (§7A.3). */
import { errnoCode } from "../../core/errors.ts";
import { observedSize, readTranscriptBytes } from "../../core/transcript/cursor-io.ts";
import { parseCodexTranscriptLine } from "./emit.ts";
import { CodexLiveCursor } from "./live-cursor.ts";
import { withOwnedRollout } from "./owned-rollout.ts";
import {
  classifyCodexSessionHeader,
  type RolloutHeader,
  readCodexRolloutHeader,
} from "./session-header.ts";
import {
  type CodexRolloutBoundary,
  codexRolloutBoundary,
  rolloutBoundaryPhase,
} from "./turn-end.ts";

// The survey's first hook follows at most 82 KiB of records. Leave room for larger
// startup instructions, and fall back if the whole prefix cannot be verified.
const maxFreshBytes = 1024 * 1024;

/** A provisional path can accumulate an open turn until SessionStart authenticates it. */
export class CodexOpenTurn {
  open: CodexRolloutBoundary | undefined;

  observe(boundary: CodexRolloutBoundary | undefined): void {
    if (!boundary) return;
    if (rolloutBoundaryPhase[boundary.type] === "start") this.open = boundary;
    else if (boundary.turnId === this.open?.turnId) this.open = undefined;
  }
}

type Baseline = {
  readonly cursor: CodexLiveCursor;
  readonly prefix?: Prefix | undefined;
  readonly readError?: unknown;
};

type Prefix = {
  readonly committedPrefixBytes: number;
  readonly header: RolloutHeader | "unread_backlog";
  readonly drop?: "unparseable" | "session_mismatch" | "unread_backlog";
  readonly open?: CodexRolloutBoundary | undefined;
};

/** Both the header and the forward cursor's file identity come from this owned descriptor. */
export function codexTranscriptBaseline(
  path: string,
  nativeSessionId: string | undefined,
  recoverOpenTurn: boolean,
): Baseline {
  try {
    return withOwnedRollout(path, (fd, stat) => {
      const size = Number(stat.size);
      const prefix =
        nativeSessionId === undefined
          ? undefined
          : readPrefix(fd, size, nativeSessionId, recoverOpenTurn);
      const trusted = !prefix || prefix.header === "match" || prefix.header === "pending";
      const authority =
        nativeSessionId === undefined
          ? undefined
          : { nativeSessionId, headerPending: prefix?.header === "pending" };
      const cursor = new CodexLiveCursor(
        path,
        prefix?.committedPrefixBytes ?? size,
        trusted ? stat : undefined,
        authority,
      );
      return { cursor, prefix };
    });
  } catch (error) {
    if (errnoCode(error) === "ENOENT") {
      const authority =
        nativeSessionId === undefined ? undefined : { nativeSessionId, headerPending: true };
      return { cursor: new CodexLiveCursor(path, undefined, undefined, authority) };
    }
    const size = observedSize(path);
    // A failed verification cannot authorize a file that appears after the failed read.
    return { cursor: new CodexLiveCursor(path, size ?? 0, undefined), readError: error };
  }
}

function readPrefix(
  fd: number,
  size: number,
  nativeSessionId: string,
  recoverOpenTurn: boolean,
): Prefix {
  if (!recoverOpenTurn || size === 0) {
    const header = readCodexRolloutHeader(fd, size, nativeSessionId);
    return header === "match" || header === "pending"
      ? { header, committedPrefixBytes: header === "pending" ? 0 : size }
      : { header, committedPrefixBytes: size, drop: header };
  }
  if (size > maxFreshBytes)
    return { committedPrefixBytes: size, header: "unread_backlog", drop: "unread_backlog" };
  const bytes = readTranscriptBytes(fd, 0, size);
  if (bytes.length !== size)
    throw Object.assign(new Error("Incomplete Codex rollout prefix."), { code: "ESTALE" });
  const committedPrefixBytes = bytes.lastIndexOf(0x0a) + 1;
  if (committedPrefixBytes === 0) return { committedPrefixBytes, header: "pending" };
  const lines = bytes.toString("utf8", 0, committedPrefixBytes).split("\n");
  const header = classifyCodexSessionHeader(lines.shift() as string, nativeSessionId);
  if (header !== "match") return { committedPrefixBytes, header, drop: header };

  const turn = new CodexOpenTurn();
  let dropped = false;
  for (const line of lines) {
    if (!line.trim()) continue;
    const item = parseCodexTranscriptLine(line);
    if (item === undefined) dropped = true;
    else turn.observe(codexRolloutBoundary(item));
  }
  return {
    open: turn.open,
    committedPrefixBytes,
    header,
    ...(dropped && { drop: "unparseable" }),
  };
}

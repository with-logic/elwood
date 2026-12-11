/** Recover the first open turn before Codex's lazy SessionStart, without publishing history (§7A.3). */
import { errnoCode } from "../../core/errors.ts";
import { observedSize, readTranscriptBytes } from "../../core/transcript/cursor-io.ts";
import { parseCodexTranscriptLine } from "./emit.ts";
import { CodexLiveCursor } from "./live-cursor.ts";
import { matchesCodexSessionHeader } from "./payload.ts";
import { withOwnedRollout } from "./resume-cursor.ts";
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
  readonly fresh?: FreshTurn | undefined;
  readonly unverified?: boolean;
  readonly readError?: unknown;
};

/** Snapshot from the same owned descriptor that supplies the cursor's identity. */
export function codexTranscriptBaseline(path: string, freshNativeSessionId?: string): Baseline {
  try {
    return withOwnedRollout(path, (fd, stat) => {
      const size = Number(stat.size);
      const fresh =
        freshNativeSessionId !== undefined && size > 0
          ? readFreshCodexTurn(fd, size, freshNativeSessionId)
          : undefined;
      const cursor = new CodexLiveCursor(
        path,
        fresh?.committed ?? size,
        fresh?.trustedHeader === false ? undefined : stat,
      );
      return { cursor, fresh, unverified: fresh?.drop !== undefined };
    });
  } catch (error) {
    if (errnoCode(error) === "ENOENT")
      return { cursor: new CodexLiveCursor(path, undefined, undefined) };
    const size = observedSize(path);
    return {
      // A failed verification cannot authorize a replacement that appears after the failed read.
      cursor: new CodexLiveCursor(path, size ?? 0, undefined),
      unverified: true,
      readError: error,
    };
  }
}

type FreshTurn = {
  readonly committed: number;
  readonly trustedHeader: boolean;
  readonly drop?: "unparseable" | "unread_backlog";
  readonly open?: CodexRolloutBoundary | undefined;
};

function readFreshCodexTurn(fd: number, size: number, nativeSessionId: string): FreshTurn {
  if (size > maxFreshBytes)
    return { committed: size, trustedHeader: false, drop: "unread_backlog" };
  const bytes = readTranscriptBytes(fd, 0, size);
  if (bytes.length !== size)
    throw Object.assign(new Error("Incomplete Codex rollout prefix."), { code: "ESTALE" });
  const committed = bytes.lastIndexOf(0x0a) + 1;
  const lines = bytes.toString("utf8", 0, committed).split("\n");
  const header = parseCodexTranscriptLine(lines.shift() as string);
  if (!matchesCodexSessionHeader(header, nativeSessionId))
    return { committed, trustedHeader: false, drop: "unparseable" };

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
    committed,
    trustedHeader: true,
    ...(dropped && { drop: "unparseable" }),
  };
}

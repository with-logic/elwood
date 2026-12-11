/** Recover the first open turn before Codex's lazy SessionStart, without publishing history (§7A.3). */
import { isRecord } from "../../core/predicates.ts";
import { BoundedTranscriptCursor } from "../../core/transcript/cursor.ts";
import { observedSize, readTranscriptBytes } from "../../core/transcript/cursor-io.ts";
import { parseCodexTranscriptLine } from "./emit.ts";
import { payloadOf } from "./payload.ts";
import { withOwnedRollout } from "./resume-cursor.ts";
import { type CodexRolloutBoundary, codexRolloutBoundary } from "./turn-end.ts";

// The survey's first hook follows at most 82 KiB of records. Leave room for larger
// startup instructions, and fall back if the whole prefix cannot be verified.
const maxFreshBytes = 1024 * 1024;

/** A provisional path can accumulate an open turn until SessionStart authenticates it. */
export class CodexOpenTurn {
  open: CodexRolloutBoundary | undefined;

  observe(boundary: CodexRolloutBoundary | undefined): void {
    if (boundary?.type === "task_started") this.open = boundary;
    else if (boundary && boundary.turnId === this.open?.turnId) this.open = undefined;
  }
}

export function codexTranscriptBaseline(path: string, freshNativeSessionId?: string) {
  const size = observedSize(path);
  const fresh =
    size !== undefined && freshNativeSessionId
      ? readFreshCodexTurn(path, size, freshNativeSessionId)
      : undefined;
  return { cursor: new BoundedTranscriptCursor(path, { size: fresh?.committed ?? size }), fresh };
}

function readFreshCodexTurn(path: string, size: number, nativeSessionId: string) {
  if (size === 0 || size > maxFreshBytes) return undefined;
  try {
    return withOwnedRollout(path, (fd) => {
      const bytes = readTranscriptBytes(fd, 0, size);
      const committed = bytes.lastIndexOf(0x0a) + 1;
      const lines = bytes.toString("utf8", 0, committed).split("\n");
      const header: unknown = JSON.parse(lines.shift() as string);
      if (
        !isRecord(header) ||
        header["type"] !== "session_meta" ||
        payloadOf(header)?.["id"] !== nativeSessionId
      )
        return undefined;

      const turn = new CodexOpenTurn();
      let dropped = false;
      for (const line of lines) {
        if (!line.trim()) continue;
        const item = parseCodexTranscriptLine(line);
        if (item === undefined) {
          dropped = true;
          continue;
        }
        turn.observe(codexRolloutBoundary(item));
      }
      return { open: turn.open, committed, dropped };
    });
  } catch {
    // An unreadable file or invalid session header leaves forward observation available.
    return undefined;
  }
}

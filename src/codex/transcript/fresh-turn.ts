/** Recover the first open turn before Codex's lazy SessionStart, without publishing history (§7A.3). */
import { isRecord } from "../../core/predicates.ts";
import { readTranscriptBytes } from "../../core/transcript/cursor-io.ts";
import { parseCodexTranscriptLine } from "./emit.ts";
import { payloadOf } from "./payload.ts";
import { withOwnedRollout } from "./resume-cursor.ts";
import { type CodexRolloutBoundary, codexRolloutBoundary } from "./turn-end.ts";

// The survey's first hook follows at most 82 KiB of records. Leave room for larger
// startup instructions, and fall back if the whole prefix cannot be verified.
const maxFreshBytes = 1024 * 1024;

export function readFreshCodexTurn(path: string, size: number, nativeSessionId: string) {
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

      let open: CodexRolloutBoundary | undefined;
      let dropped = false;
      for (const line of lines) {
        if (!line.trim()) continue;
        const item = parseCodexTranscriptLine(line);
        if (item === undefined) {
          dropped = true;
          continue;
        }
        const boundary = codexRolloutBoundary(item);
        if (boundary?.type === "task_started") open = boundary;
        else if (boundary && boundary.turnId === open?.turnId) open = undefined;
      }
      return { open, committed, dropped };
    });
  } catch {
    // An unreadable file or invalid session header leaves forward observation available.
    return undefined;
  }
}

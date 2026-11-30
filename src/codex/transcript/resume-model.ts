/** Read Codex's last usable native turn model from a verified rollout (PRD §5.6, C-CODEX-21). */
import { isRecord } from "../../core/predicates.ts";
import { readTranscriptBytes } from "../../core/transcript/cursor-io.ts";
import { payloadOf } from "./payload.ts";

const maxTailBytes = 1024 * 1024;
const maxModelBytes = 1024;
const newline = 0x0a;
const utf8 = new TextDecoder("utf-8", { fatal: true });

/** The latest complete turn context may supply a model. Leave history reconstruction to
 * Codex when a newer rollback or compaction makes that context insufficient evidence. */
export function readCodexResumeModel(fd: number, size: number): string | undefined {
  try {
    const start = Math.max(0, size - maxTailBytes);
    const boundary = Math.max(0, start - 1);
    const tail = readTranscriptBytes(fd, boundary, size - boundary);
    if (tail.length !== size - boundary) return undefined;
    let end = tail.lastIndexOf(newline);
    // The preceding byte identifies a complete first row but never supplies model data.
    const first = start === 0 ? 0 : tail.indexOf(newline) + 1;
    while (end > first) {
      const lineStart = tail.lastIndexOf(newline, end - 1) + 1;
      const item: unknown = JSON.parse(utf8.decode(tail.subarray(lineStart, end)));
      if (!isRecord(item) || typeof item["type"] !== "string") return undefined;
      const type = item["type"];
      const payload = payloadOf(item);
      if (
        type === "compacted" ||
        (type === "event_msg" && payload?.["type"] === "thread_rolled_back")
      )
        return undefined;
      if (type === "turn_context") return modelSelector(payload?.["model"]);
      end = lineStart - 1;
    }
  } catch {
    // This optional metadata must not disable verified observation of new appends.
  }
  return undefined;
}

function modelSelector(model: unknown): string | undefined {
  return typeof model === "string" &&
    model.trim() !== "" &&
    model.isWellFormed() &&
    !model.includes("\0") &&
    Buffer.byteLength(model) <= maxModelBytes
    ? model
    : undefined;
}

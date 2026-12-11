/** Read Codex's latest applied or recorded turn model from a verified rollout (PRD §5.6, C-CODEX-21). */
import { isRecord } from "../../core/predicates.ts";
import { readTranscriptBytes } from "../../core/transcript/cursor-io.ts";
import { appliedSettingsPayload, payloadOf } from "./payload.ts";

// Bound launch-time reads while leaving room for output written after the last turn context.
const maxTailBytes = 1024 * 1024;
// Provider-qualified model IDs fit without letting the rollout supply a large shell argument.
const maxModelBytes = 1024;
const newline = 0x0a;
const utf8 = new TextDecoder("utf-8", { fatal: true });

export type CodexResumeModelRead = {
  readonly model: string | undefined;
  readonly failed: boolean;
};
const missingModel: CodexResumeModelRead = { model: undefined, failed: false };
const failedRead: CodexResumeModelRead = { model: undefined, failed: true };

/** Scan newest first: a picker change can supersede the last turn without starting another one. */
export function readCodexResumeModel(
  fd: number,
  rolloutSizeBytes: number,
  nativeSessionId: string,
): CodexResumeModelRead {
  try {
    const start = Math.max(0, rolloutSizeBytes - maxTailBytes);
    const boundary = Math.max(0, start - 1);
    const tail = readTranscriptBytes(fd, boundary, rolloutSizeBytes - boundary);
    if (tail.length !== rolloutSizeBytes - boundary) return failedRead;
    let end = tail.lastIndexOf(newline);
    // The preceding byte identifies a complete first row but never supplies model data.
    const first = start === 0 ? 0 : tail.indexOf(newline) + 1;
    while (end > first) {
      const lineStart = tail.lastIndexOf(newline, end - 1) + 1;
      const item: unknown = JSON.parse(utf8.decode(tail.subarray(lineStart, end)));
      if (!isRecord(item) || typeof item["type"] !== "string") return failedRead;
      const type = item["type"];
      const payload = payloadOf(item);
      if (
        type === "compacted" ||
        (type === "event_msg" && payload?.["type"] === "thread_rolled_back")
      )
        return missingModel;
      if (type === "turn_context")
        return { model: modelSelector(payload?.["model"]), failed: false };
      const applied = appliedSettingsPayload(item, nativeSessionId);
      if (applied) {
        const settings = applied["thread_settings"];
        const model = isRecord(settings) ? modelSelector(settings["model"]) : undefined;
        return { model, failed: false };
      }
      end = lineStart - 1;
    }
  } catch {
    return failedRead;
  }
  return missingModel;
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

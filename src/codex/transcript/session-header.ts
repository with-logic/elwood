/** Match the first committed rollout record to the native ID supplied by its hook or resume locator (§7A.3, C-CODEX-30). */
import { readSync } from "node:fs";
import { isRecord } from "../../core/predicates.ts";
import { staleRollout } from "./owned-rollout.ts";
import { payloadOf } from "./payload.ts";

export type RolloutHeader = "match" | "pending" | "session_mismatch" | "unparseable";
const maxHeaderBytes = 256 * 1024;
const headerReadSize = 16 * 1024;

export function classifyCodexSessionHeader(
  line: string,
  nativeSessionId: string,
): Exclude<RolloutHeader, "pending"> {
  let item: unknown;
  try {
    item = JSON.parse(line);
  } catch {
    return "unparseable";
  }
  const id = isRecord(item) && item["type"] === "session_meta" && payloadOf(item)?.["id"];
  return typeof id === "string" && id.trim() !== "" && id === nativeSessionId
    ? "match"
    : "session_mismatch";
}

/** Stop at the first newline, including when the OS supplies short reads. */
export function readCodexRolloutHeader(
  fd: number,
  size: number,
  nativeSessionId: string,
): RolloutHeader {
  const bytes = Buffer.allocUnsafe(Math.min(size, maxHeaderBytes));
  let offset = 0;
  while (offset < bytes.length) {
    const length = Math.min(bytes.length - offset, headerReadSize);
    const count = readSync(fd, bytes, offset, length, offset);
    if (count === 0) throw staleRollout();
    const end = offset + count;
    const newline = bytes.subarray(offset, end).indexOf(0x0a);
    if (newline !== -1)
      return classifyCodexSessionHeader(
        bytes.toString("utf8", 0, offset + newline),
        nativeSessionId,
      );
    offset = end;
  }
  return offset === maxHeaderBytes ? "unparseable" : "pending";
}

/** A bounded first committed session_meta record identifies Codex rollout authority (§7A.4, C-STATE-15). */
import { readSync } from "node:fs";
import { isRecord } from "../../core/predicates.ts";
import { payloadOf } from "./payload.ts";

const maxHeaderBytes = 256 * 1024;
const headerReadSize = 16 * 1024;

export function matchesRolloutHeader(fd: number, size: number, nativeSessionId: string): boolean {
  const bytes = Buffer.allocUnsafe(Math.min(size, maxHeaderBytes));
  let offset = 0;
  while (offset < bytes.length) {
    const count = readSync(
      fd,
      bytes,
      offset,
      Math.min(bytes.length - offset, headerReadSize),
      offset,
    );
    if (count === 0) break;
    const end = offset + count;
    const newline = bytes.subarray(offset, end).indexOf(10);
    if (newline !== -1) {
      try {
        const item: unknown = JSON.parse(bytes.toString("utf8", 0, offset + newline));
        return (
          isRecord(item) &&
          item["type"] === "session_meta" &&
          payloadOf(item)?.["id"] === nativeSessionId &&
          nativeSessionId.trim().length > 0
        );
      } catch {
        return false;
      }
    }
    offset = end;
  }
  return false;
}

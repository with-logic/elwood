/** A bounded first committed session_meta record identifies Codex rollout authority (§7A.4, C-STATE-15). */
import { readSync } from "node:fs";
import { isRecord } from "../../core/predicates.ts";
import { isCodexNativeSessionId } from "../native-session-id.ts";
import { payloadOf } from "./payload.ts";

const maxHeaderBytes = 256 * 1024;
const initialReadBytes = 4096;

/** One cursor's workspace. Reread the open descriptor on every check to detect in-place rewrites. */
export class CodexRolloutHeader {
  private bytes = Buffer.allocUnsafe(initialReadBytes);
  private cachedLine: Buffer | undefined;
  private cachedId: string | undefined;

  matches(fd: number, size: number, nativeSessionId: string): boolean {
    const limit = Math.min(size, maxHeaderBytes);
    const cachedEnd = this.cachedLine === undefined ? 0 : this.cachedLine.length + 1;
    let offset = 0;
    while (offset < limit) {
      if (offset === this.bytes.length) {
        const grown = Buffer.allocUnsafe(Math.min(maxHeaderBytes, offset * 2));
        this.bytes.copy(grown);
        this.bytes = grown;
      }
      // An unchanged header needs just its previous bytes and newline.
      const windowEnd = offset < cachedEnd ? cachedEnd : limit;
      const end = Math.min(limit, this.bytes.length, windowEnd);
      const count = readSync(fd, this.bytes, offset, end - offset, offset);
      if (count === 0) break;
      const newline = this.bytes.subarray(offset, offset + count).indexOf(10);
      if (newline !== -1) {
        const line = this.bytes.subarray(0, offset + newline);
        if (!this.cachedLine?.equals(line)) {
          this.cachedLine = Buffer.from(line);
          this.cachedId = headerId(line);
        }
        return this.cachedId === nativeSessionId;
      }
      offset += count;
    }
    return false;
  }
}

function headerId(line: Buffer): string | undefined {
  try {
    const item: unknown = JSON.parse(line.toString("utf8"));
    const id = isRecord(item) && item["type"] === "session_meta" && payloadOf(item)?.["id"];
    return isCodexNativeSessionId(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/** Classify the header in the bounded snapshot used to recover a startup turn. */
export function classifyCodexPrefixHeader(
  bytes: Buffer,
  nativeSessionId: string,
): "matched" | "foreign" | "invalid" {
  const newline = bytes.subarray(0, maxHeaderBytes).indexOf(10);
  const id = newline < 0 ? undefined : headerId(bytes.subarray(0, newline));
  if (id === undefined) return "invalid";
  return id === nativeSessionId ? "matched" : "foreign";
}

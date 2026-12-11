/** Verify the saved rollout and anchor forward observation at its pre-launch EOF (C-STATE-15). */
import { type BigIntStats, readSync } from "node:fs";
import { isRecord } from "../../core/predicates.ts";
import { OwnedTranscriptCursor, withOwnedTranscript } from "../../core/transcript/owned-cursor.ts";
import { payloadOf } from "./payload.ts";
import { type CodexResumeModelRead, readCodexResumeModel } from "./resume-model.ts";

const maxHeaderBytes = 256 * 1024;
const headerReadSize = 16 * 1024;
/** Verify the first session_meta ID and baseline the rollout at its pre-launch EOF.
 * Missing, unsafe, or mismatched rollout identity returns undefined for hook-based discovery.
 * With includeModel, a verified cursor also carries a model when its bounded tail supplies one.
 * Missing or failed model evidence leaves model undefined. A failed read sets modelReadFailed. */
export function seedCodexResumeCursor(
  path: string,
  nativeSessionId: string,
  includeModel = false,
): CodexResumeCursor | undefined {
  try {
    return withOwnedTranscript(path, (fd, stat) => {
      const header = readRolloutHeader(fd);
      if (!isRecord(header) || header["type"] !== "session_meta") return undefined;
      if (payloadOf(header)?.["id"] !== nativeSessionId) return undefined;
      const modelRead = includeModel
        ? readCodexResumeModel(fd, Number(stat.size), nativeSessionId)
        : undefined;
      return new CodexResumeCursor(path, stat, modelRead);
    });
  } catch {
    return undefined;
  }
}

function readRolloutHeader(fd: number): unknown {
  const bytes = Buffer.allocUnsafe(maxHeaderBytes);
  let offset = 0;
  while (offset < bytes.length) {
    const length = Math.min(bytes.length - offset, headerReadSize);
    const count = readSync(fd, bytes, offset, length, offset);
    if (count === 0) break;
    const end = offset + count;
    const lineEnd = bytes.subarray(offset, end).indexOf(0x0a);
    if (lineEnd !== -1) return JSON.parse(bytes.toString("utf8", 0, offset + lineEnd));
    offset = end;
  }
  return undefined;
}

class CodexResumeCursor extends OwnedTranscriptCursor {
  readonly model: string | undefined;
  readonly modelReadFailed: boolean;
  constructor(path: string, stat: BigIntStats, modelRead: CodexResumeModelRead | undefined) {
    super(path, stat);
    this.model = modelRead?.model;
    this.modelReadFailed = modelRead?.failed === true;
  }
}

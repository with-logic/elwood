/** Verify the saved rollout and anchor observation at its pre-launch EOF (C-STATE-15). */
import { OwnedTranscriptCursor, withOwnedTranscript } from "../../core/transcript/owned-cursor.ts";
import { readCodexResumeModel } from "./resume-model.ts";
import { CodexRolloutCursor } from "./rollout-cursor.ts";

/** Missing or untrusted rollout metadata leaves hook discovery available.
 * With includeModel, a bounded tail read can supply the model. If that read fails,
 * modelReadFailed is true and the verified cursor remains usable. */
export function seedCodexResumeCursor(path: string, nativeSessionId: string, includeModel = false) {
  try {
    return withOwnedTranscript(path, (fd, stat) => {
      const size = Number(stat.size);
      const cursor = new CodexRolloutCursor(path, stat, nativeSessionId, true);
      if (!cursor.matchesSessionHeader(fd, size)) return undefined;
      const modelRead = includeModel ? readCodexResumeModel(fd, size, nativeSessionId) : undefined;
      return Object.assign(cursor, {
        // Picker evidence starts at this saved EOF and rechecks the same session on each descriptor.
        appendedRecords: (sinceTimestampMs: number) =>
          new OwnedTranscriptCursor(path, stat, size, (fd, bytes) =>
            cursor.matchesSessionHeader(fd, bytes),
          ).appendedRecords(sinceTimestampMs),
        model: modelRead?.model,
        modelReadFailed: modelRead?.failed === true,
      });
    });
  } catch {
    return undefined;
  }
}

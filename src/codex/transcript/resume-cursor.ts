/** Verify the saved rollout and anchor observation at its pre-launch EOF (C-STATE-15). */
import { withOwnedRollout } from "./owned-rollout.ts";
import { readCodexResumeModel } from "./resume-model.ts";
import { CodexRolloutCursor } from "./rollout-cursor.ts";
import { matchesRolloutHeader } from "./rollout-header.ts";

/** Missing or untrusted rollout metadata leaves hook discovery available. */
export function seedCodexResumeCursor(path: string, nativeSessionId: string, includeModel = false) {
  try {
    return withOwnedRollout(path, (fd, stat) => {
      const size = Number(stat.size);
      if (!matchesRolloutHeader(fd, size, nativeSessionId)) return undefined;
      const modelRead = includeModel ? readCodexResumeModel(fd, size) : undefined;
      const cursor = new CodexRolloutCursor(path, stat, nativeSessionId, true);
      return Object.assign(cursor, {
        model: modelRead?.model,
        modelReadFailed: modelRead?.failed === true,
      });
    });
  } catch {
    return undefined;
  }
}

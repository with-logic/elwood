/** Anchor a fresh rollout cursor and its optional private startup observation to one file (§7A). */
import { errnoCode } from "../../core/errors.ts";
import { withOwnedTranscript } from "../../core/transcript/owned-cursor.ts";
import { CodexRolloutCursor } from "./rollout-cursor.ts";

export function openCodexRolloutCursor(
  path: string,
  nativeSessionId?: string,
  fresh = false,
): CodexRolloutCursor {
  try {
    return withOwnedTranscript(path, (fd, stat) => {
      const cursor = new CodexRolloutCursor(path, stat, nativeSessionId);
      if (fresh && nativeSessionId)
        cursor.initializeStartup(fd, Number(stat.size), nativeSessionId);
      return cursor;
    });
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") throw error;
    return new CodexRolloutCursor(path, undefined, nativeSessionId);
  }
}

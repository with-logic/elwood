/** Anchor a fresh rollout cursor and its optional private startup observation to one file (§7A). */
import { errnoCode } from "../../core/errors.ts";
import { withOwnedTranscript } from "../../core/transcript/owned-cursor.ts";
import { CodexRolloutCursor } from "./rollout-cursor.ts";

type OpenedRollout = { readonly cursor: CodexRolloutCursor; readonly startupReadError?: unknown };

export function openCodexRolloutCursor(
  path: string,
  nativeSessionId?: string,
  shouldReadStartupPrefix = false,
): OpenedRollout {
  try {
    return withOwnedTranscript(path, (fd, stat) => {
      const cursor = new CodexRolloutCursor(path, stat, nativeSessionId);
      if (shouldReadStartupPrefix && nativeSessionId) {
        try {
          cursor.initializeStartup(fd, Number(stat.size), nativeSessionId);
        } catch (error) {
          // A transient read failure with a verified descriptor only affects the private snapshot.
          if (errnoCode(error) !== "EIO") throw error;
          return { cursor, startupReadError: error };
        }
      }
      return { cursor };
    });
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") throw error;
    return { cursor: new CodexRolloutCursor(path, undefined, nativeSessionId) };
  }
}

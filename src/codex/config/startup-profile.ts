/** Resolve the fresh launch's profile layout from its native startup version (PRD §5.3, C-API-23). */
import { settledNativeSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { supportsCodexProfileFiles } from "./profile.ts";

// Both the boxed welcome and the compact header identify the running CLI.
const nativeVersionRow =
  /^[ \t]*(?:│[ \t]*)?>_ OpenAI Codex \(v(\d+\.\d+\.\d+)(?:[+-][\w.-]+)?\)[ \t]*│?[ \t]*$/m;

export function trackCodexStartupProfile(
  profile: string | undefined,
  preflight: boolean | undefined,
) {
  const selected = profile || undefined;
  let observing = preflight !== undefined && selected !== undefined;
  let fileProfile = preflight === true ? selected : undefined;
  const end = () => {
    observing = false;
  };
  return {
    fileProfile: () => fileProfile,
    end,
    observe(terminal: ElwoodTerminal) {
      if (!observing) return;
      const frame = settledNativeSnapshot(terminal);
      const version = frame && nativeVersionRow.exec(frame.text)?.[1];
      if (version === undefined) return;
      // A concurrent update can replace the executable between preflight and PTY launch.
      fileProfile = supportsCodexProfileFiles(version) ? selected : undefined;
      end();
    },
  };
}

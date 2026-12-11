/** Observe native settings appended after a Codex picker selection (PRD §5.3, C-API-24). */
import { isRecord } from "../../core/predicates.ts";
import { loadCodexRolloutPath } from "../../state/codex-rollout.ts";
import type { LaunchOwnership } from "../../state/launch-ownership.ts";
import { appliedSettingsPayload } from "./payload.ts";
import { seedCodexResumeCursor } from "./resume-cursor.ts";

type AppliedSettings = { readonly model: string; readonly effort?: string };

/** Capture EOF before the committing Enter. With no verified sidecar the picker uses its screen. */
export function observeCodexAppliedSettings(
  sessionDir: string,
  nativeSessionId: string | undefined,
  read: LaunchOwnership["readFile"],
): (() => AppliedSettings | "pending" | undefined) | undefined {
  if (!nativeSessionId) return undefined;
  try {
    const path = loadCodexRolloutPath(sessionDir, nativeSessionId, read);
    if (path === undefined) return undefined;
    const cursor = seedCodexResumeCursor(path, nativeSessionId);
    if (!cursor) return undefined;
    const appended = cursor.appendedRecords(Date.now());
    let latest: AppliedSettings | undefined;
    let invalid = false;
    return () => {
      if (invalid) return undefined;
      try {
        const { records, pending } = appended();
        for (const row of records) {
          const payload = appliedSettingsPayload(row, nativeSessionId);
          if (payload) latest = settingsOf(payload["thread_settings"]);
        }
        return pending ? "pending" : latest;
      } catch {
        // A rotated, truncated or unreadable rollout cannot confirm this operation.
        invalid = true;
        return undefined;
      }
    };
  } catch {
    return undefined;
  }
}

function settingsOf(value: unknown): AppliedSettings | undefined {
  if (!isRecord(value)) return undefined;
  const model = value["model"];
  const effort = value["reasoning_effort"];
  if (typeof model !== "string" || model.length === 0) return undefined;
  return typeof effort === "string" ? { model, effort } : { model };
}

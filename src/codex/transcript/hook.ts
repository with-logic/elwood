/** Attach to the current native Codex conversation at an authenticated path-bearing hook (§7A.3). */
import type { CodexHookEvent } from "../hooks/index.ts";
import type { CodexTranscriptWatcher } from "./watcher.ts";

export function observeCodexHookTranscript(
  watcher: CodexTranscriptWatcher | undefined,
  event: CodexHookEvent,
  nativeSessionId: string | undefined,
): void {
  const path = event.transcript_path;
  if (
    !(path && event.session_id.trim()) ||
    (nativeSessionId && nativeSessionId !== event.session_id)
  )
    return;
  if (!nativeSessionId && event.hook_event_name !== "SessionStart") {
    watcher?.observeFirstPath(path, event.session_id);
    return;
  }
  const fresh =
    !nativeSessionId && event.hook_event_name === "SessionStart" && event.source === "startup";
  watcher?.observe(path, event.session_id, fresh);
}

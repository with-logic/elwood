/** Dispatch the native Codex events that claim and complete a prompt (PRD §7A.3). */
import type { CodexHookEventFor } from "../../src/index.ts";
import { ptys } from "./helpers.ts";

export function ownershipHooks(session: { elwoodSessionId: string; cwd: string }) {
  const root = { session_id: "codex-1", cwd: session.cwd };
  return {
    submit: (turn_id: string, prompt: string) =>
      ptys[0]!.dispatchHook(session.elwoodSessionId, {
        ...root,
        hook_event_name: "UserPromptSubmit",
        turn_id,
        prompt,
      } satisfies CodexHookEventFor<"UserPromptSubmit">),
    stop: (turn_id: string, session_id = root.session_id) =>
      ptys[0]!.dispatchHook(session.elwoodSessionId, {
        ...root,
        hook_event_name: "Stop",
        session_id,
        turn_id,
        stop_hook_active: false,
      } satisfies CodexHookEventFor<"Stop">),
  };
}

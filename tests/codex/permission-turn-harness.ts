/** A physical Codex prompt with independently ordered native hooks and rollout (C-ATTN-02). */
import type { CodexHookEventFor, CodexToolEvent } from "../../src/codex/hooks/index.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys } from "./helpers.ts";
import { boundaries } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

export const idle = codexTty(capturedFrame("codex-0.174.0/composer/idle-70"));
export async function permissionTurn(scenario: Parameters<typeof boundaries>[0] = "esc-interrupt") {
  const h = await launch();
  const { session } = h;
  const pty = ptys[0]!;
  const root = boundaries(scenario);
  const turn_id = root.start.payload.turn_id;
  const common = { session_id: "codex-1", cwd: h.cwd, transcript_path: h.path };
  const dispatch = (event: CodexToolEvent | CodexHookEventFor<"UserPromptSubmit">) =>
    pty.dispatchHook(session.elwoodSessionId, event);
  return {
    ...h,
    pty,
    turn: turn_id,
    tool(hook_event_name: "PermissionRequest" | "PostToolUse", id = turn_id) {
      return dispatch({
        ...common,
        hook_event_name,
        turn_id: id,
        tool_name: "Bash",
        tool_use_id: id,
        tool_input: { command: "pwd" },
      });
    },
    submit: () =>
      dispatch({ ...common, turn_id, hook_event_name: "UserPromptSubmit", prompt: "first" }),
    async start() {
      h.append(root.start);
      await h.poll();
    },
    end: () => h.append({ ...root.end, timestamp: new Date().toISOString() }),
  };
}

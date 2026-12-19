/** A physical Codex prompt with independently ordered native hooks and rollout (C-ATTN-02). */
import type { CodexHookEventFor, CodexToolEvent } from "../../src/codex/hooks/index.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys } from "./helpers.ts";
import { boundaries } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

export const idle = codexTty(capturedFrame("codex-0.174.0/composer/idle-70"));

export function permissionHooks(h: Awaited<ReturnType<typeof launch>>, turn_id: string) {
  const { session } = h;
  const pty = ptys[0]!;
  const common = { session_id: "codex-1", cwd: h.cwd, transcript_path: h.path };
  const dispatch = (event: CodexToolEvent | CodexHookEventFor<"UserPromptSubmit">) =>
    pty.dispatchHook(session.elwoodSessionId, event);
  return {
    tool(
      hook_event_name: "PermissionRequest" | "PostToolUse",
      turnId = turn_id,
      toolUseId = turnId,
    ) {
      return dispatch({
        ...common,
        hook_event_name,
        turn_id: turnId,
        tool_name: "Bash",
        tool_use_id: toolUseId,
        tool_input: { command: "pwd" },
      });
    },
    submit: () =>
      dispatch({ ...common, turn_id, hook_event_name: "UserPromptSubmit", prompt: "first" }),
  };
}

export async function permissionTurn(scenario: Parameters<typeof boundaries>[0] = "esc-interrupt") {
  const h = await launch();
  const root = boundaries(scenario);
  const turn = root.start.payload.turn_id;
  return {
    ...h,
    ...permissionHooks(h, turn),
    pty: ptys[0]!,
    turn,
    async start() {
      h.append(root.start);
      await h.poll();
    },
    end: () => h.append({ ...root.end, timestamp: new Date().toISOString() }),
  };
}

/** Stop before the first submit hook so the test can order it against permission requests. */
export async function firstPermissionPrompt(
  scenario?: Parameters<typeof permissionTurn>[0],
  sendId?: string,
) {
  const h = await permissionTurn(scenario);
  await h.attach();
  await h.paint(idle);
  const send = h.session.sendPrompt("first", {
    inputTarget: "unchecked",
    ...(sendId && { sendId }),
  });
  await h.poll();
  await send;
  return h;
}

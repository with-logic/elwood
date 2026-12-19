/** A physical Codex prompt with independently ordered native hooks and rollout (C-ATTN-02). */
import { deepStrictEqual } from "node:assert";
import { vi } from "vitest";
import type { CodexHookEventFor, CodexToolEvent } from "../../src/codex/hooks/index.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { boundaries } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

export const idle = codexTty(capturedFrame("codex-0.174.0/composer/idle-70"));

export function permissionHooks(h: Awaited<ReturnType<typeof launch>>, turn_id: string) {
  const { session } = h;
  const pty = ptys[0]!;
  const common = (withPath: boolean) => ({
    session_id: "codex-1",
    cwd: h.cwd,
    ...(withPath && { transcript_path: h.path }),
  });
  const dispatch = (event: CodexToolEvent | CodexHookEventFor<"UserPromptSubmit">) =>
    pty.dispatchHook(session.elwoodSessionId, event);
  return {
    tool(
      hook_event_name: "PermissionRequest" | "PostToolUse",
      turnId = turn_id,
      toolUseId = turnId,
      withPath = true,
    ) {
      return dispatch({
        ...common(withPath),
        hook_event_name,
        turn_id: turnId,
        tool_name: "Bash",
        tool_use_id: toolUseId,
        tool_input: { command: "pwd" },
      });
    },
    submit: (withPath = true) =>
      dispatch({
        ...common(withPath),
        turn_id,
        hook_event_name: "UserPromptSubmit",
        prompt: "first",
      }),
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
    end: (at = Date.now()) => h.append({ ...root.end, timestamp: new Date(at).toISOString() }),
  };
}

/** Stop before the first submit hook so the test can order it against permission requests. */
export async function firstPermissionPrompt(scenario?: Parameters<typeof permissionTurn>[0]) {
  const h = await permissionTurn(scenario);
  await h.attach();
  await h.paint(idle);
  const send = h.session.sendPrompt("first", {
    inputTarget: "unchecked",
  });
  await h.poll();
  await send;
  const next = () => {
    const before = h.pty.writes.length;
    const sent = h.session.sendPrompt("next", { inputTarget: "unchecked" });
    void sent.catch(() => undefined);
    const heldNow = () => deepStrictEqual(h.pty.writes.slice(before), []);
    return {
      heldNow,
      async held() {
        await vi.advanceTimersByTimeAsync(500);
        heldNow();
      },
      async released() {
        await vi.advanceTimersByTimeAsync(500);
        deepStrictEqual(h.pty.writes.slice(before), [paste("next"), "\r"]);
        await sent;
      },
    };
  };
  return { ...h, next };
}

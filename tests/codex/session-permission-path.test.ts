/** Only a turn's own hooks can authorize permission clearance from a rollout (C-ATTN-02). */
import { expect, test, vi } from "vitest";
import type { CodexHookEventFor } from "../../src/index.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { boundaries } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

test.each([
  "rollout only",
  "SessionStart",
  "other turn",
  "before Enter",
  "own hook",
  "own hook before submit",
] as const)("C-ATTN-02 a pathless permission requires the owning hook (%s)", async (source) => {
  const h = await launch();
  const root = boundaries("esc-interrupt");
  const turn_id = root.start.payload.turn_id;
  const common = { session_id: "codex-1", cwd: h.cwd, turn_id };
  const tool = { tool_name: "Bash", tool_use_id: "one", tool_input: { command: "pwd" } } as const;
  await h.attach();
  await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70")));
  const pty = ptys[0]!;
  const dispatch = (hook: Record<string, unknown>) =>
    pty.dispatchHook(h.session.elwoodSessionId, hook);
  const pre = (id: string) =>
    dispatch({
      ...common,
      ...tool,
      turn_id: id,
      transcript_path: h.path,
      hook_event_name: "PreToolUse",
    } satisfies CodexHookEventFor<"PreToolUse">);
  if (source === "before Enter") await pre(turn_id);
  const first = h.session.sendMessage("first");
  await vi.advanceTimersByTimeAsync(250);
  await first;
  if (source === "SessionStart")
    await dispatch({
      ...common,
      hook_event_name: "SessionStart",
      source: "resume",
      transcript_path: h.path,
    });
  if (source === "other turn") await pre("other");
  if (source === "own hook" || source === "own hook before submit") await pre(turn_id);
  if (source === "own hook before submit")
    await dispatch({
      ...common,
      hook_event_name: "UserPromptSubmit",
      prompt: "first",
    } satisfies CodexHookEventFor<"UserPromptSubmit">);
  h.append(root.start);
  await h.poll();
  await dispatch({
    ...common,
    ...tool,
    hook_event_name: "PermissionRequest",
    transcript_path: null,
  } satisfies CodexHookEventFor<"PermissionRequest">);
  expect(h.session.status).toBe("blocked");
  const before = pty.writes.length;
  const sent = h.session.sendPrompt("next", { inputTarget: "unchecked" });
  void sent.catch(() => {});
  h.append({ ...root.end, timestamp: new Date().toISOString() });
  await vi.advanceTimersByTimeAsync(750);
  if (source !== "own hook" && source !== "own hook before submit") {
    expect(h.session.status).toBe("blocked");
    expect(pty.writes.slice(before)).toEqual([]);
    await h.stopHook(turn_id);
    await vi.advanceTimersByTimeAsync(750);
  }
  expect(pty.writes.slice(before)).toEqual([paste("next"), "\r"]);
  await sent;
});

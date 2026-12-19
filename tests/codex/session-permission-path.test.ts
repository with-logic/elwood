/** Only a turn's own hooks can authorize permission clearance from a rollout (C-ATTN-02). */
import { deepStrictEqual, strictEqual } from "node:assert";
import { expect, test, vi } from "vitest";
import type { CodexHookEventFor } from "../../src/index.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { boundaries } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

async function setup() {
  const h = await launch();
  const root = boundaries("esc-interrupt");
  const turn_id = root.start.payload.turn_id;
  const common = { session_id: "codex-1", cwd: h.cwd, turn_id };
  const tool = { tool_name: "Bash", tool_use_id: "one", tool_input: { command: "pwd" } } as const;
  await h.attach();
  await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70")));
  const pty = ptys[0]!;
  const dispatch = async (hook: Record<string, unknown>) => {
    const reply = await pty.dispatchHook(h.session.elwoodSessionId, hook);
    strictEqual(reply.exitCode, 0);
  };
  const pre = (id: string, transcript_path: string | null = h.path) =>
    dispatch({
      ...common,
      ...tool,
      turn_id: id,
      transcript_path,
      hook_event_name: "PreToolUse",
    } satisfies CodexHookEventFor<"PreToolUse">);
  const submit = (prompt: string, id = turn_id) =>
    dispatch({
      ...common,
      turn_id: id,
      hook_event_name: "UserPromptSubmit",
      prompt,
    } satisfies CodexHookEventFor<"UserPromptSubmit">);
  const enter = async (sent = h.session.sendMessage("first")) => {
    await vi.advanceTimersByTimeAsync(250);
    await sent;
  };
  const request = async () => {
    h.append(root.start);
    await h.poll();
    await dispatch({
      ...common,
      ...tool,
      hook_event_name: "PermissionRequest",
      transcript_path: null,
    } satisfies CodexHookEventFor<"PermissionRequest">);
    strictEqual(h.session.status, "blocked");
  };
  const checkClearance = async (record: "turn" | "command", held: boolean) => {
    const before = pty.writes.length;
    const sent = h.session.sendPrompt("next", { inputTarget: "unchecked" });
    void sent.catch(() => {});
    const timestamp = new Date().toISOString();
    if (record === "command")
      h.append({
        type: "event_msg",
        timestamp,
        payload: {
          type: "item_completed",
          turn_id,
          thread_id: common.session_id,
          item: { type: "CommandExecution", id: tool.tool_use_id, status: "completed" },
        },
      });
    else h.append({ ...root.end, timestamp });
    await vi.advanceTimersByTimeAsync(750);
    if (held) {
      strictEqual(h.session.status, "blocked");
      deepStrictEqual(pty.writes.slice(before), []);
      await h.stopHook(turn_id);
      await vi.advanceTimersByTimeAsync(750);
    }
    deepStrictEqual(pty.writes.slice(before), [paste("next"), "\r"]);
    await sent;
  };
  return {
    ...h,
    pty,
    turn_id,
    common,
    tool,
    dispatch,
    pre,
    submit,
    enter,
    request,
    checkClearance,
  };
}

test.each([
  "rollout only",
  "SessionStart",
  "other turn",
  "before Enter",
  "own hook",
  "own hook before submit",
])("C-ATTN-02 a pathless permission requires the owning hook (%s)", async (source) => {
  const h = await setup();
  if (source === "before Enter") await h.pre(h.turn_id);
  await h.enter();
  if (source === "SessionStart")
    await h.dispatch({
      ...h.common,
      hook_event_name: "SessionStart",
      source: "resume",
      transcript_path: h.path,
    } satisfies CodexHookEventFor<"SessionStart"> & { readonly turn_id: string });
  if (source === "other turn") await h.pre("other");
  if (source === "own hook" || source === "own hook before submit") await h.pre(h.turn_id);
  if (source === "own hook before submit") await h.submit("first");
  await h.request();
  await h.checkClearance("turn", source !== "own hook" && source !== "own hook before submit");
});

test("C-ATTN-02 guidance invalidates an earlier unidentified hook path", async () => {
  const h = await setup();
  await h.enter(h.session.sendPrompt("first", { inputTarget: "unchecked" }));
  await h.submit("first", "older");
  expect(h.session.status).toBe("running");
  await h.pre(h.turn_id);
  const guidance = h.session.sendGuidance("steer");
  await vi.advanceTimersByTimeAsync(500);
  expect(h.pty.writes.slice(-2)).toEqual([paste("steer"), "\r"]);
  await guidance;
  await h.submit("steer");
  await h.request();
  await h.checkClearance("turn", true);
});

test.each([
  "unique",
  "repeated before",
  "repeated across",
  "completed before",
])("C-ATTN-02 only a unique command clears after identification (%s)", async (order) => {
  const h = await setup();
  await h.enter();
  await h.pre(h.turn_id);
  if (order === "repeated before") await h.pre(h.turn_id, null);
  if (order === "completed before")
    await h.dispatch({
      ...h.common,
      ...h.tool,
      hook_event_name: "PostToolUse",
      transcript_path: null,
    } satisfies CodexHookEventFor<"PostToolUse">);
  await h.submit("first");
  if (order === "repeated across") await h.pre(h.turn_id, null);
  await h.request();
  await h.checkClearance("command", order !== "unique");
});

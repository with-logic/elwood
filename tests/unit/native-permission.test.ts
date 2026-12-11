/** Tool/turn ownership for live permission attention (PRD §5.3, C-ATTN-01). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ElwoodActivityEvent, ElwoodAgentKind } from "../../src/core/activity/index.ts";
import { NativePermissionRequests } from "../../src/core/native-permission.ts";
import { matchingPermissionTool } from "../../src/core/permission-tool.ts";

type Row = Record<string, unknown>;
const now = "2026-12-11T12:34:00Z";
beforeEach(() => vi.spyOn(Date, "now").mockReturnValue(Date.parse(now)));
afterEach(() => vi.restoreAllMocks());
function suite(agent: ElwoodAgentKind = "claude") {
  const changed = vi.fn();
  let nativeId: string | undefined = "session";
  const watcher = new NativePermissionRequests(() => nativeId, changed);
  const hook = (hook_event_name: string, overrides: Row = {}) =>
    watcher.beginHook(agent, {
      hook_event_name,
      session_id: "session",
      transcript_path: "path",
      prompt_id: "turn",
      turn_id: "turn",
      tool_name: "Bash",
      tool_input: { command: "date" },
      ...overrides,
    });
  const activity = (raw: unknown, overrides: Partial<ElwoodActivityEvent> = {}) =>
    watcher.observeActivity({
      agent,
      elwoodSessionId: "elwood",
      source: "transcript",
      kind: "tool_result",
      label: "output",
      transcriptPath: "path",
      toolUseId: "tool",
      raw,
      ...overrides,
    } as ElwoodActivityEvent);
  return {
    watcher,
    changed,
    hook,
    activity,
    session: (id: string | undefined) => {
      nativeId = id;
    },
  };
}

test("C-ATTN-01 a handler answer, screen clearance, session change or early completion invalidates pending approval", () => {
  const h = suite();
  h.hook("UserPromptSubmit");
  h.hook("PermissionRequest")!({ behavior: "allow" }, true);
  h.hook("PermissionRequest")!({ behavior: "deny" }, true);
  const pending = h.hook("PermissionRequest")!;
  h.watcher.reset();
  pending(undefined, true);
  const foreign = h.hook("PermissionRequest")!;
  h.session("different");
  foreign(undefined, true);
  h.session("session");
  const ended = h.hook("PermissionRequest", { tool_use_id: "t" })!;
  h.hook("PostToolUseFailure", { tool_use_id: "t" });
  ended(undefined, true);
  expect(h.changed).not.toHaveBeenCalled();
});
test("C-ATTN-01 parallel permissions raise once and clear only after the last owning call", () => {
  const h = suite();
  h.hook("PreToolUse", { tool_use_id: "one" });
  h.hook("PermissionRequest")!(undefined, true);
  h.hook("PermissionRequest", { tool_use_id: "two" })!(undefined, true);
  h.hook("PostToolUse", { tool_use_id: "other" });
  h.hook("PostToolUse");
  h.hook("PermissionDenied", { tool_use_id: "one" });
  expect(h.changed.mock.calls).toEqual([[true, "hook"]]);
  h.hook("PostToolUse", { tool_use_id: "two" });
  expect(h.changed.mock.calls).toEqual([
    [true, "hook"],
    [false, "hook"],
  ]);
});
test("C-ATTN-01 an ambiguous or evicted pre-tool candidate cannot authorize a single tool result", () => {
  const h = suite();
  h.hook("UserPromptSubmit");
  const add = (n: number) => h.hook("PreToolUse", { tool_use_id: String(n) });
  add(0);
  add(1);
  h.hook("PermissionRequest")!(undefined, true);
  h.hook("PostToolUse", { tool_use_id: "0" });
  for (let i = 1; i <= 66; i++) add(i);
  h.hook("PermissionRequest")!(undefined, true);
  h.hook("PostToolUse", { tool_use_id: "1" });
  expect(h.changed.mock.calls).toEqual([[true, "hook"]]);
  h.hook("StopFailure")!(undefined, true);
  expect(h.changed.mock.calls.at(-1)).toEqual([false, "hook", true]);
});
test("C-ATTN-01 foreign, incomplete and question hooks cannot create or resolve a permission", () => {
  const h = suite();
  h.session(undefined);
  expect(h.hook("PreToolUse")).toBeUndefined();
  expect(h.hook("PermissionRequest")).toBeUndefined();
  h.hook("UserPromptSubmit");
  h.hook("UserPromptSubmit");
  for (const field of [
    { agent_id: "child" },
    { prompt_id: 7 },
    { prompt_id: "" },
    { session_id: null },
    { session_id: "" },
    { session_id: "foreign" },
    { prompt_id: "previous" },
    { transcript_path: "other" },
    { tool_name: 7 },
    { tool_name: "AskUserQuestion" },
  ]) {
    expect(h.hook("PermissionRequest", field)).toBeUndefined();
  }
  h.hook("PermissionRequest")!(undefined, true);
  const stop = h.hook("Stop")!;
  stop({ decision: "block" }, false);
  stop(undefined, false);
  h.hook("PermissionRequest")!(undefined, true);
  stop(undefined, true);
  expect(h.changed.mock.calls).toEqual([[true, "hook"]]);
  h.hook("UserPromptSubmit", { prompt_id: "next" });
  expect(h.changed.mock.calls.at(-1)).toEqual([false, "hook"]);
  h.hook("Stop", { prompt_id: "next" })!(undefined, true);
  expect(h.hook("PermissionRequest", { prompt_id: "next" })).toBeUndefined();
  h.hook("UserPromptSubmit", { prompt_id: "next" });
  expect(h.hook("PermissionRequest", { prompt_id: "next" })).toBeTypeOf("function");
});
test("C-ATTN-01 transcript authority requires the current path, main turn, and a fresh timestamp", () => {
  const h = suite("codex");
  const ended = {
    type: "event_msg",
    timestamp: now,
    payload: { type: "turn_aborted", turn_id: "turn" },
  };
  h.activity(ended);
  h.hook("UserPromptSubmit");
  h.activity(ended);
  h.hook("PermissionRequest")!(undefined, true);
  h.activity(ended, { source: "terminal" });
  h.activity(ended, { transcriptPath: "other" });
  h.activity(null);
  h.activity({});
  h.session("foreign");
  h.activity(ended);
  h.session(undefined);
  h.activity({ ...ended, timestamp: new Date(0).toISOString() });
  expect(h.changed.mock.calls).toEqual([[true, "hook"]]);
  h.activity(ended);
  expect(h.changed.mock.calls.at(-1)).toEqual([false, "transcript", true]);
});
test("C-ATTN-01 input matching requires the tool and complete input, allowing Codex's added description", () => {
  const pre = { tool_name: "Bash", tool_input: { command: "one" } };
  for (const [agent, override, expected] of [
    ["claude", { tool_name: "Other" }, false],
    ["claude", { tool_input: { command: "one" } }, true],
    ["claude", { tool_input: { command: "one", description: "text" } }, false],
    ["codex", { tool_input: null }, false],
    ["codex", { tool_input: { command: "two" } }, false],
    ["codex", { tool_input: { command: "one", description: "text" } }, true],
    ["codex", { tool_input: { command: "two", description: "text" } }, false],
  ] as const)
    expect(matchingPermissionTool({ ...pre, ...override }, pre, agent)).toBe(expected);
});

test("C-ATTN-01 a cleared screen invalidates only its single permission", () => {
  const h = suite();
  h.hook("UserPromptSubmit");
  expect(h.watcher.captureScreenOwner()()).toBe(true);
  h.hook("PreToolUse", { tool_use_id: "first" });
  h.hook("PreToolUse", { tool_use_id: "second", tool_input: { command: "pwd" } });
  const pending = h.hook("PermissionRequest")!;
  expect(h.watcher.captureScreenOwner()()).toBe(true);
  pending(undefined, true);
  h.hook("PermissionRequest", { tool_input: { command: "pwd" } })!({ continue: true }, true);
  h.hook("PermissionRequest", { tool_use_id: "next" })!({ decision: "block" }, true);
  const other = h.hook("PermissionRequest", { tool_input: { command: "absent" } })!;
  expect(h.watcher.captureScreenOwner()()).toBe(false);
  h.hook("PostToolUse", { tool_use_id: "second" });
  expect(h.changed.mock.calls).toEqual([
    [true, "hook"],
    [false, "hook"],
  ]);
  expect(h.watcher.captureScreenOwner()()).toBe(true);
  other(undefined, true);
  expect(h.changed).toHaveBeenCalledTimes(2);
});

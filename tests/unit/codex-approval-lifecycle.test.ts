/** Native Codex approvals can end only on their own tool or turn records (C-ATTN-01/02). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CodexHookEvent } from "../../src/codex/hooks/index.ts";
import {
  approvalHarness,
  base,
  bash,
  end,
  item,
  prompt,
  record,
  stop,
} from "../helpers/codex-approval-lifecycle.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
test("C-ATTN-01 parallel caller decisions preserve distinct permission owners", () => {
  const { tracker, request, append, session, attention, paint } = approvalHarness();
  tracker.hook(prompt);
  const a = request("a");
  const b = request("b");
  paint("blank");
  expect(session.status).toBe("running");
  expect(attention.holdsInput).toBe(true);
  b(undefined);
  a(undefined);
  append(item("a"));
  expect(session.status).toBe("blocked");
  const pending = request("c");
  append(item("c"));
  pending(undefined);
  append(item("b"));
  expect(session.status).toBe("running");
  expect(attention.holdsInput).toBe(false);
});

test("C-ATTN-02 only a fresh owned CommandExecution can release a Bash request", () => {
  const { tracker, request, append, session, switchThread } = approvalHarness();
  tracker.hook(prompt);
  request("a")(undefined);
  const beforeRequestMs = Date.now() - 1;
  append(item("a"), beforeRequestMs);
  append(item("other"));
  append(item("a", "in_progress"));
  append(item(undefined));
  append({ ...item("a"), turn_id: "old" });
  append({ ...item("a"), item: null });
  append({ ...item("a"), item: { type: "UserMessage", id: "a" } });
  tracker.record("old/path", record(item("a")));
  tracker.record(base.transcript_path, null);
  tracker.record(base.transcript_path, { type: "response_item" });
  tracker.record(base.transcript_path, { type: "event_msg" });
  tracker.record(base.transcript_path, { ...record(item("a")), timestamp: "invalid" });
  append(null);
  append({ ...item("a"), thread_id: undefined });
  expect(session.status).toBe("blocked");
  switchThread();
  append(item("a"));
  expect(session.status).toBe("blocked");
});

test("C-ATTN-02 a turn-end receipt predating the newest approval cannot clear it", () => {
  const { tracker, request, append, session } = approvalHarness();
  append(end);
  tracker.hook(prompt);
  request("a")(undefined);
  const firstRequestMs = Date.now();
  vi.advanceTimersByTime(1);
  request()(undefined);
  append(end, firstRequestMs);
  expect(session.status).toBe("blocked");
  append(end);
  expect(session.status).toBe("ready");
});

test("C-ATTN-02 same-turn submits preserve approval, while old Stop cannot clear a newer turn", () => {
  const { tracker, request, session } = approvalHarness();
  tracker.hook(prompt);
  request("a")(undefined);
  const oldStop = tracker.hook(stop)!;
  tracker.hook(prompt);
  expect(session.status).toBe("blocked");
  const next = { ...base, turn_id: "next" };
  tracker.hook({ ...prompt, ...next });
  tracker.hook({ ...bash, ...next, hook_event_name: "PermissionRequest" })!(undefined);
  oldStop(undefined);
  expect(session.status).toBe("blocked");
  tracker.hook({ ...stop, ...next })!(undefined);
  expect(session.status).toBe("running");
});

const permission = { ...bash, hook_event_name: "PermissionRequest" } as const;
test.each([
  [
    "subagent",
    { ...base, hook_event_name: "SubagentStart", agent_id: "agent", agent_type: "worker" },
  ],
  ["startup", { ...base, hook_event_name: "SessionStart", source: "startup" }],
  ["empty turn", { ...permission, turn_id: "" }],
  ["empty path", { ...permission, transcript_path: "" }],
  ["older turn", { ...permission, turn_id: "old" }],
  ["foreign thread", { ...permission, session_id: "foreign" }],
  ["foreign path", { ...permission, transcript_path: "another" }],
  ["synchronous question", { ...permission, tool_name: "unknown:request_user_input" }],
  ["asynchronous question", { ...permission, tool_name: "unknown:request_user_input_async" }],
  ["compaction", { ...base, hook_event_name: "PreCompact", trigger: "auto" }],
] satisfies [
  string,
  CodexHookEvent,
][])("C-ATTN-01 a %s hook cannot acquire an approval hold", (_label, event) => {
  const { tracker, attention } = approvalHarness();
  tracker.hook(prompt);
  expect(tracker.hook(event)).toBeUndefined();
  expect(attention.holdsInput).toBe(false);
});
test("C-ATTN-01 a permission needs a current turn on the same native thread", () => {
  const { tracker, attention, switchThread } = approvalHarness();
  expect(tracker.hook(permission)).toBeUndefined();
  tracker.hook(prompt);
  switchThread();
  expect(tracker.hook({ ...permission, session_id: "other" })).toBeUndefined();
  expect(attention.holdsInput).toBe(false);
});

test("C-ATTN-02 an unrelated dialog survives a blank redraw and the native tool ending", () => {
  const { tracker, request, paint, append, session } = approvalHarness();
  tracker.hook(prompt);
  request("a")(undefined);
  paint("gate");
  paint("blank");
  append(item("a"));
  expect(session.status).toBe("blocked");
  expect(session.inputBlocking).toBe(true);
  paint("composer");
  expect(session.status).toBe("ready");
});

test("C-ATTN-02 tool completion during shutdown cannot release input", () => {
  const { tracker, request, append, session } = approvalHarness();
  tracker.hook(prompt);
  request("a")(undefined);
  session.closing.abort();
  append(item("a"));
  expect(session.inputBlocking).toBe(true);
  expect(session.status).toBe("blocked");
});

test("C-ATTN-02 a working-to-idle redraw cannot retire another submission's approval", async () => {
  const { tracker, request, paint, pty, terminal, stopCompletion, session } = approvalHarness();
  tracker.hook(prompt);
  paint("working");
  request("a")(undefined);
  stopCompletion.submitted();
  pty.emitData("busy");
  await vi.advanceTimersByTimeAsync(10);
  await terminal.settled();
  paint("working");
  paint("composer");
  expect(session.status).toBe("blocked");
});

test("C-ATTN-01 a delayed decision cannot republish after a verified turn-end frame", async () => {
  const { tracker, request, paint, append, pty, terminal, session } = approvalHarness();
  tracker.hook(prompt);
  request("a")(undefined);
  const late = request("b");
  pty.emitData("busy");
  await vi.advanceTimersByTimeAsync(10);
  await terminal.settled();
  paint("working");
  paint("composer", false);
  expect(session.status).toBe("blocked");
  paint("composer");
  expect(session.status).toBe("ready");
  late(undefined);
  append(item("a"));
  expect(session.status).toBe("ready");
});

test("C-ATTN-02 a patch approval belongs to its tool even when a command reuses its ID", () => {
  const { tracker, session, append } = approvalHarness();
  const patch = { ...bash, tool_name: "apply_patch", tool_use_id: "same" } as const;
  tracker.hook(prompt);
  tracker.hook({ ...patch, hook_event_name: "PermissionRequest" })!(undefined);
  append(item("same"));
  expect(session.status).toBe("blocked");
  tracker.hook({ ...patch, hook_event_name: "PostToolUse" });
  expect(session.status).toBe("running");
});

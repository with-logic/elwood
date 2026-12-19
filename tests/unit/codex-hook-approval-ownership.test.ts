/** Hook-only permission evidence belongs to its native turn and invocation (C-ATTN-02). */
import { expect, test, vi } from "vitest";
import { isCodexHookEvent } from "../../src/codex/hooks/validate.ts";
import { CodexApprovals } from "../../src/codex/session/approval/index.ts";
import type { RawApprovalHook } from "../../src/codex/session/approval/invocations.ts";
import type { PermissionAttention } from "../../src/runtime/session/permission-attention.ts";

const base = { cwd: "/project", session_id: "native", turn_id: "turn" };
const submit = { ...base, hook_event_name: "UserPromptSubmit", prompt: "inspect" } as const;
const bash = { ...base, tool_name: "Bash", tool_input: { command: "pwd" } } as const;
const pre = { ...bash, hook_event_name: "PreToolUse" } as const;
const request = { ...bash, hook_event_name: "PermissionRequest" } as const;
const post = { ...bash, hook_event_name: "PostToolUse", tool_response: {} } as const;
const stop = { ...base, hook_event_name: "Stop", stop_hook_active: false } as const;

function assertableHooks() {
  const settle = vi.fn<(requiresHuman: boolean) => void>();
  const attention = {
    holdsInput: false,
    tracksTurnEnd: false,
    acceptsEndingAt: vi.fn(() => false),
    begin: vi.fn(() => settle),
    complete: vi.fn(),
    end: vi.fn(),
    discard: vi.fn<PermissionAttention["discard"]>(),
  };
  const owner = { generation: 1 };
  let active = false;
  const tracker = new CodexApprovals(
    attention,
    () => "native",
    (turnId) => (active && turnId === submit.turn_id ? owner : undefined),
  );
  function hook(event: RawApprovalHook, inferredId?: string) {
    if (event === submit) active = true;
    return tracker.hook(event, inferredId);
  }
  return { hook, settle, attention };
}

test("C-ATTN-02 stale Stops cannot retire a newer submit with the same ID", () => {
  const h = assertableHooks();
  expect(h.hook(stop)?.(undefined)).toBe(true);
  h.hook(submit);
  const ending = h.hook(stop)!;
  h.hook(submit);
  expect(ending(undefined)).toBe(false);
  expect(h.hook(stop)?.(undefined)).toBe(true);
  expect(h.attention.end).toHaveBeenCalledTimes(1);
});

test("C-ATTN-01 question, foreign and unowned requests never raise permission attention", () => {
  const h = assertableHooks();
  expect(h.hook(request)).toBeUndefined();
  h.hook(submit);
  expect(h.hook({ ...request, session_id: "foreign" })).toBeUndefined();
  const nativeQuestion: unknown = { ...request, tool_name: "request_user_input_async" };
  if (!isCodexHookEvent(nativeQuestion)) throw new Error("Expected a validated native question");
  expect(h.hook(nativeQuestion)).toBeUndefined();
  expect(h.hook({ ...request, turn_id: "" })).toBeUndefined();
  expect(h.hook({ ...request, turn_id: "other" })).toBeUndefined();
  // The raw bridge can carry a subagent marker on a tool event.
  const child = { ...request, agent_id: "child" };
  expect(h.hook(child)).toBeUndefined();
  expect(h.attention.begin).not.toHaveBeenCalled();
});

test("C-ATTN-02 duplicate invocation IDs cannot clear newer permissions", () => {
  const h = assertableHooks();
  h.hook(submit);
  const tool_use_id = "reuse";
  h.hook({ ...pre, tool_use_id });
  h.hook({ ...request, tool_use_id })!(undefined);
  h.hook({ ...post, tool_use_id });
  expect(h.attention.complete).toHaveBeenLastCalledWith(
    JSON.stringify(["Bash", tool_use_id]),
    "hook",
    expect.any(Number),
  );
  h.hook({ ...pre, tool_use_id });
  h.hook({ ...request, tool_use_id })!(undefined);
  expect(h.attention.begin).toHaveBeenLastCalledWith(undefined, {
    preTool: true,
    ownsInvocation: expect.any(Function),
  });
  h.hook({ ...post, tool_use_id });
  expect(h.attention.complete).toHaveBeenLastCalledWith(undefined, "hook", expect.any(Number));
  expect(h.hook(stop)?.(undefined)).toBe(true);
});

test("C-ATTN-02 untracked and reused IDs fall back to owning turn clearance", () => {
  const h = assertableHooks();
  h.hook(submit);
  const unnamed: unknown = { ...request, tool_name: "", tool_use_id: "known" };
  if (!isCodexHookEvent(unnamed)) throw new Error("Expected a validated raw tool hook");
  for (const untrackable of [
    request,
    unnamed,
    { ...request, tool_use_id: "" },
    { ...request, tool_use_id: "x".repeat(257) },
    { ...request, tool_name: `mcp__${"x".repeat(257)}`, tool_use_id: "short" } as const,
  ]) {
    h.hook(untrackable)!(undefined);
    expect(h.attention.begin).toHaveBeenLastCalledWith(undefined, {
      preTool: true,
      ownsInvocation: expect.any(Function),
    });
  }
  for (let n = 0; n < 256; n++) h.hook({ ...pre, tool_use_id: String(n) });
  h.hook({ ...request, tool_use_id: "after-limit" })!(undefined);
  expect(h.attention.begin).toHaveBeenLastCalledWith(undefined, {
    preTool: true,
    ownsInvocation: expect.any(Function),
  });
  h.hook(request, "0")!(undefined);
  expect(h.attention.begin).toHaveBeenLastCalledWith(JSON.stringify(["Bash", "0"]), {
    preTool: true,
    ownsInvocation: expect.any(Function),
  });
  h.hook(request, "0")!(undefined);
  expect(h.attention.begin).toHaveBeenLastCalledWith(undefined, {
    preTool: true,
    ownsInvocation: expect.any(Function),
  });
});

test("C-ATTN-02 native tool names and explicit invocation IDs take precedence over inference", () => {
  const h = assertableHooks();
  h.hook(submit);
  const native = { tool_name: "custom.run", tool_use_id: "actual" };
  h.hook({ ...pre, ...native }, "inferred");
  h.hook({ ...request, ...native }, "inferred")?.(undefined);
  h.hook({ ...post, ...native }, "inferred");
  const key = JSON.stringify(["custom.run", "actual"]);
  expect(h.attention.begin).toHaveBeenCalledExactlyOnceWith(key, {
    preTool: true,
    ownsInvocation: expect.any(Function),
  });
  expect(h.attention.complete).toHaveBeenCalledExactlyOnceWith(key, "hook", expect.any(Number));
});

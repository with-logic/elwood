/** Native Claude session, prompt and invocation ownership for Bash approvals (C-ATTN-01/02). */
import { expect, test, vi } from "vitest";
import { normalizeClaudeHookEvent } from "../../src/claude/normalize.ts";
import { ClaudeApprovals } from "../../src/claude/session/approval.ts";

function harness() {
  const settle = vi.fn();
  const attention = {
    begin: vi.fn(() => settle),
    complete: vi.fn(),
    end: vi.fn(),
  } satisfies ConstructorParameters<typeof ClaudeApprovals>[0];
  let nativeId: string | undefined = "s";
  const owner = new ClaudeApprovals(attention, () => nativeId);
  const hook = (name: string, fields: Record<string, unknown> = {}, inferred?: string) =>
    owner.hook(
      normalizeClaudeHookEvent({
        hook_event_name: name,
        session_id: "s",
        prompt_id: "p",
        transcript_path: "path",
        tool_name: "Bash",
        tool_input: { command: "date" },
        ...fields,
      }),
      inferred,
    );
  return {
    owner,
    settle,
    attention,
    hook,
    setSession: (id: string) => {
      nativeId = id;
    },
  };
}
const result = {
  type: "user",
  sessionId: "s",
  isSidechain: false,
  promptId: "p",
  timestamp: new Date(1_000).toISOString(),
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tool" }] },
};
test("C-ATTN-01 only the active main prompt/path can start an approval and late submissions cannot replace it", () => {
  const h = harness();
  h.owner.record(result, "p");
  h.hook("PreToolUse", { tool_use_id: "unused" });
  const obsolete = h.hook("UserPromptSubmit", { prompt_id: "old" })!;
  const submit = h.hook("UserPromptSubmit")!;
  obsolete(undefined);
  submit({ decision: "block", reason: "no" });
  h.hook("UserPromptSubmit", { session_id: "foreign" })!(undefined);
  submit(undefined);
  h.hook("UserPromptSubmit")!(undefined);
  h.hook("UserPromptSubmit")!(undefined);
  for (const [name, fields] of [
    ["PreToolUse", { agent_id: "child" }],
    ["PreToolUse", { session_id: "wrong" }],
    ["PreToolUse", { transcript_path: "" }],
    ["PermissionRequest", { prompt_id: "" }],
    ["PreToolUse", { prompt_id: "other" }],
    ["PermissionRequest", { transcript_path: "wrong" }],
    ["PreToolUse", { tool_name: "AskUserQuestion" }],
    ["PreToolUse", { tool_name: undefined }],
    ["Other", {}],
  ] as const)
    expect(h.hook(name, fields)).toBeUndefined();
  expect(h.attention.begin).not.toHaveBeenCalled();
  h.hook("PreToolUse", { tool_use_id: "tool" });
  h.hook("PermissionRequest", {}, "tool")!(undefined);
  expect(h.attention.begin).toHaveBeenCalledTimes(1);
  expect(h.settle).toHaveBeenCalledWith(true);
  h.setSession("wrong");
  h.hook("PermissionRequest", { session_id: "wrong" });
  h.owner.record(result, "p");
  expect(h.attention.begin).toHaveBeenCalledTimes(1);
});
test("C-ATTN-02 an obsolete Stop or repeated tool ID cannot clear a successor", () => {
  const h = harness();
  h.hook("UserPromptSubmit")!(undefined);
  h.hook("PreToolUse", { tool_use_id: "a" });
  const stop = h.hook("Stop")!;
  h.hook("PreToolUse", { tool_use_id: "a" });
  h.hook("PermissionRequest", { tool_use_id: "a" })!(undefined);
  h.hook("PostToolUseFailure", { tool_use_id: "a" });
  h.hook("PermissionDenied", { tool_use_id: "a" });
  stop(undefined);
  expect(h.attention.complete).not.toHaveBeenCalled();
  const stale = h.hook("Stop")!;
  h.hook("UserPromptSubmit", { prompt_id: "other" })!(undefined);
  stale(undefined);
  expect(h.attention.end).toHaveBeenCalledTimes(2);
  h.hook("StopFailure", { prompt_id: "other" })!(undefined);
  expect(h.attention.end).toHaveBeenLastCalledWith("hook", true);
  h.hook("PreToolUse", { prompt_id: "other" });
  h.hook("PreToolUse", { tool_name: "Read", prompt_id: "new" });
  h.hook("PreToolUse", { prompt_id: "new", transcript_path: "otherpath" });
  h.hook("PreToolUse", { prompt_id: "new", tool_use_id: "newTool" });
  h.hook("PostToolUse", { prompt_id: "new", tool_use_id: "newTool" });
  expect(h.attention.complete).toHaveBeenLastCalledWith(
    "newTool",
    "hook",
    Number.POSITIVE_INFINITY,
  );
  h.hook("Stop", { prompt_id: "new" })!(undefined);
  expect(h.attention.end).toHaveBeenLastCalledWith("hook", false);
});

test.each([
  "PostToolUseFailure",
  "PermissionDenied",
] as const)("C-ATTN-02 %s completes a uniquely identified invocation", (event) => {
  const h = harness();
  h.hook("UserPromptSubmit")!(undefined);
  h.hook("PreToolUse", { tool_use_id: "tool" })!(undefined);
  h.hook("PermissionRequest", {}, "tool")!(undefined);
  h.hook(event, { tool_use_id: "tool" });
  expect(h.attention.complete).toHaveBeenCalledExactlyOnceWith(
    "tool",
    "hook",
    Number.POSITIVE_INFINITY,
  );
});
test("C-ATTN-01 a standalone and an uncorrelated permission respect caller arbitration", () => {
  const h = harness();
  h.hook("UserPromptSubmit")!(undefined);
  h.hook("PermissionRequest", { tool_use_id: "explicit" })!({ behavior: "deny" });
  expect(h.settle).toHaveBeenLastCalledWith(false);
  h.hook("PermissionRequest")!(undefined);
  expect(h.attention.begin).toHaveBeenLastCalledWith(undefined);
  h.hook("PostToolUse", {});
  expect(h.attention.complete).not.toHaveBeenCalled();
  h.hook("PreToolUse", {});
  for (let i = 0; i <= 65; i++) h.hook("PreToolUse", { tool_use_id: `t${i}` });
  h.hook("PermissionRequest", { tool_use_id: "t0" })!(undefined);
  h.hook("PostToolUse", { tool_use_id: "t0" });
  expect(h.attention.complete).toHaveBeenCalledWith("t0", "hook", Number.POSITIVE_INFINITY);
});
test("C-ATTN-02 only matching user tool_result blocks in a valid native main-transcript record count", () => {
  const h = harness();
  h.hook("UserPromptSubmit")!(undefined);
  h.hook("PreToolUse", { tool_use_id: "tool" });
  for (const row of [
    null,
    { ...result, type: "assistant" },
    { ...result, timestamp: 4 },
    { ...result, timestamp: "invalid" },
    { ...result, isSidechain: true },
    { ...result, sessionId: "other" },
    { ...result, promptId: "other" },
    { ...result, message: null },
    { ...result, message: { role: "assistant" } },
    { ...result, message: { role: "user", content: "text" } },
    {
      ...result,
      message: {
        role: "user",
        content: [null, { type: "text" }, { type: "tool_result", tool_use_id: "another" }],
      },
    },
  ])
    h.owner.record(row, "p");
  h.owner.record(result, "foreign");
  expect(h.attention.complete).not.toHaveBeenCalled();
  h.owner.record(result, "p");
  expect(h.attention.complete).toHaveBeenLastCalledWith("tool", "transcript", 1_000);
});

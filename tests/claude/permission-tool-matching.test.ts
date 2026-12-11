/** Conservative ownership of Claude file and extensible-tool permissions (C-ATTN-01/02). */
import { expect, test, vi } from "vitest";
import { normalizeClaudeHookEvent } from "../../src/claude/normalize.ts";
import { ClaudePermissionTools } from "../../src/claude/session/permission-tools.ts";

function harness() {
  const attention = {
    begin: vi.fn(() => vi.fn<(requiresHuman: boolean) => void>()),
    complete: vi.fn(),
  } satisfies ConstructorParameters<typeof ClaudePermissionTools>[0];
  const tools = new ClaudePermissionTools(attention);
  const matched = vi.fn();
  function hook(name: string, tool: string, input: unknown, id?: string) {
    return tools.observe(
      normalizeClaudeHookEvent({
        hook_event_name: name,
        tool_name: tool,
        tool_input: input,
        ...(id !== undefined && { tool_use_id: id }),
      }),
      undefined,
      matched,
    );
  }
  return { hook, attention, matched };
}
test("only actual permission hooks for extensible tools can hold input; end hooks must own the tool name and id", () => {
  const h = harness();
  const input = { sender: { contents: ["message"] } };
  for (const tool of ["Read", "Agent", "mcp__host__send", "FutureTool", "AskUserQuestion"])
    h.hook("PreToolUse", tool, input, "a");
  expect(h.attention.begin).not.toHaveBeenCalled();
  expect(h.hook("PermissionRequest", "AskUserQuestion", input)).toBeUndefined();
  h.hook("PermissionRequest", "FutureTool", input)!(undefined);
  expect(h.attention.begin).toHaveBeenCalledWith(undefined);
  expect(h.attention.begin.mock.results[0]?.value).toHaveBeenCalledExactlyOnceWith(true);
  h.hook("PostToolUse", "FutureTool", input, "a");
  expect(h.attention.complete).not.toHaveBeenCalled();
  h.hook("PermissionRequest", "FutureTool", input, "b")!({ behavior: "allow" });
  expect(h.attention.begin.mock.results[1]?.value).toHaveBeenCalledExactlyOnceWith(false);
  h.hook("PostToolUse", "Read", input, "b");
  expect(h.attention.complete).not.toHaveBeenCalled();
  h.hook("PermissionDenied", "FutureTool", input, "b");
  expect(h.attention.complete).not.toHaveBeenCalled();
});
const edit = { file_path: "f", old_string: "before", new_string: "after" };
test("file inference requires every input field and exactly one outstanding matching invocation", () => {
  const h = harness();
  h.hook("PreToolUse", "Edit", edit, "one");
  h.hook("PermissionRequest", "Edit", edit, "")!(undefined);
  expect(h.matched).not.toHaveBeenCalled();
  h.hook("PreToolUse", "Edit", { ...edit, replace_all: false }, "two");
  h.hook("PermissionRequest", "Edit", { ...edit, replace_all: false })!(undefined);
  expect(h.matched).toHaveBeenCalledExactlyOnceWith("two");
  h.hook("PreToolUse", "Edit", edit, "three");
  h.hook("PermissionRequest", "Edit", edit)!(undefined);
  expect(h.attention.begin).toHaveBeenLastCalledWith(undefined);
  h.hook("PostToolUse", "Edit", edit, "three");
  h.hook("PermissionRequest", "Edit", edit)!(undefined);
  expect(h.matched).toHaveBeenLastCalledWith("one");
  h.hook("PreToolUse", "Edit", edit);
  h.hook("PermissionRequest", "Edit", edit)!(undefined);
  expect(h.matched).toHaveBeenCalledTimes(2);
});
test.each([
  ["Write", { file_path: "f", content: "original" }, "content"],
  ["Edit", edit, "old_string"],
  ["Edit", edit, "new_string"],
  ["Edit", edit, "file_path"],
] as const)("%s correlates ID-less requests using %s and field %s", (tool, input, field) => {
  const h = harness();
  const alternate = { ...input, [field]: "alternative" };
  h.hook("PreToolUse", tool, input, "original");
  h.hook("PreToolUse", tool, alternate, "alternate");
  h.hook("PermissionRequest", tool, { ...input, [field]: "unmatched" })!(undefined);
  expect(h.matched).not.toHaveBeenCalled();
  h.hook("PermissionRequest", tool, input)!(undefined);
  h.hook("PermissionRequest", tool, alternate)!(undefined);
  expect(h.matched.mock.calls).toEqual([["original"], ["alternate"]]);
});
test.each([
  ["Edit", null],
  ["Edit", { ...edit, replace_all: "false" }],
  ["Edit", { ...edit, plugin: { reason: "test" } }],
  ["Write", { file_path: "f", content: ["w"] }],
  ["Write", { file_path: "f", content: "w".repeat(256 * 1024 + 1) }],
])("unsupported %s inputs keep native permission attention without guessing an id", (tool, input) => {
  const h = harness();
  h.hook("PreToolUse", String(tool), input, "x");
  h.hook("PermissionRequest", String(tool), input)!(undefined);
  expect(h.matched).not.toHaveBeenCalled();
  expect(h.attention.begin).toHaveBeenLastCalledWith(undefined);
  expect(h.attention.begin.mock.results[1]?.value).toHaveBeenCalledExactlyOnceWith(true);
});

test("completed invocations free capacity throughout long turns", () => {
  const h = harness();
  for (let i = 0; i < 70; i++) {
    const id = String(i);
    h.hook("PreToolUse", "Edit", edit, id)!(undefined);
    h.hook("PermissionRequest", "Edit", edit)!(undefined);
    expect(h.matched).toHaveBeenLastCalledWith(id);
    h.hook("PostToolUse", "Edit", edit, id);
    expect(h.attention.complete).toHaveBeenLastCalledWith(id, "hook", Number.POSITIVE_INFINITY);
  }
});

test("a pre-tool veto retires only its own invocation without waiting for a tool result", () => {
  const h = harness();
  const old = h.hook("PreToolUse", "Edit", edit, "one")!;
  old({ permissionDecision: "allow" });
  h.hook("PostToolUse", "Edit", edit, "one");
  const next = h.hook("PreToolUse", "Edit", edit, "one")!;
  const deny = { permissionDecision: "deny" } as const;
  old(deny);
  h.hook("PermissionRequest", "Edit", edit)!(undefined);
  expect(h.matched).toHaveBeenCalledExactlyOnceWith("one");
  next(deny);
  expect(h.attention.begin.mock.results[1]?.value).toHaveBeenLastCalledWith(false);
  h.hook("PreToolUse", "Edit", edit, "replacement");
  h.hook("PermissionRequest", "Edit", edit)!(undefined);
  expect(h.matched.mock.calls).toEqual([["one"], ["replacement"]]);

  h.hook("PreToolUse", "Edit", edit)!(deny);
  expect(h.attention.begin.mock.results[3]?.value).toHaveBeenCalledExactlyOnceWith(false);
});

test("large concurrent batches keep explicit completions and defer file inference", () => {
  const h = harness();
  for (let i = 0; i < 65; i++)
    h.hook("PreToolUse", "Edit", { ...edit, file_path: String(i) }, String(i));
  const input = { ...edit, file_path: "64" };
  h.hook("PermissionRequest", "Edit", input)!(undefined);
  expect(h.matched).not.toHaveBeenCalled();
  h.hook("PostToolUse", "Edit", edit, "0");
  h.hook("PermissionRequest", "Edit", input)!(undefined);
  expect(h.matched).toHaveBeenCalledExactlyOnceWith("64");
});

test("a late host decision cannot retire a newer explicit permission with the same ID", () => {
  const h = harness();
  const retired = h.hook("PermissionRequest", "FutureTool", {}, "a")!;
  h.hook("PostToolUse", "FutureTool", {}, "a");
  h.hook("PermissionRequest", "FutureTool", {}, "a")!(undefined);
  retired({ behavior: "deny" });
  h.hook("PostToolUse", "FutureTool", {}, "a");
  expect(h.attention.complete).toHaveBeenCalledTimes(2);
});

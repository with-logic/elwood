/** Native question identity must survive independent hook delivery and turn replay (PRD §5.10). */
import { expect, test } from "vitest";
import { ClaudeQuestionHookGate } from "../../../src/claude/questions/hook-decisions.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { registry } from "./helpers.ts";
import { nativeHook } from "./lifecycle-helpers.ts";

function setup() {
  const requests = registry();
  const gate = new ClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests));
  const hook = (name: string, id: string | undefined, promptId: string) => {
    const event = nativeHook(name, { tool_use_id: id, prompt_id: promptId });
    gate.observe(event);
    gate.resolveHookResult(event.raw, undefined);
  };
  return { requests, hook, gate };
}

test.each([
  undefined,
  "mirror",
])("permission %s before PreToolUse keeps the original public request until canonical completion", (mirror) => {
  const { requests, hook, gate } = setup();
  hook("PermissionRequest", mirror, "turn");
  const [original] = requests.list();
  hook("PreToolUse", "canonical", "turn");
  expect(requests.list()).toEqual([original]);
  hook("PostToolUse", "canonical", "turn");
  expect(requests.list()).toEqual([]);
  expect(gate.blocksInput()).toBe(false);
});

test("separate identified turns with identical permission inputs have independent lifetimes", () => {
  const { requests, hook } = setup();
  hook("PreToolUse", "first", "old");
  hook("PermissionRequest", "second", "new");
  const [request] = requests.list();
  expect(request && requests.keyFor(request.id)).toBe("second");
  hook("PostToolUse", "first", "old");
  expect(requests.list()).toEqual([request]);
});

test("late closing hooks and failed transcript results cannot retire a reused tool ID on another turn", () => {
  const { requests, hook, gate } = setup();
  hook("PermissionRequest", "same", "new");
  const [request] = requests.list();
  hook("PostToolUse", "same", "old");
  gate.observe({
    ...nativeHook(),
    source: "transcript",
    kind: "tool_result",
    turnId: "old",
    toolUseId: "same",
    raw: { message: { content: [{ type: "tool_result", tool_use_id: "same", is_error: true }] } },
  });
  expect(requests.list()).toEqual([request]);
});

test("a shared tool ID requires the right turn even when both requests are still open", () => {
  const { requests, hook, gate } = setup();
  hook("PermissionRequest", "same", "first");
  hook("PermissionRequest", "same", "second");
  const [first, second] = requests.list();
  expect(first).toBeDefined();
  expect(second).toBeDefined();
  expect(gate.observe(nativeHook("PostToolUse", { tool_use_id: "same" }))).toBe(false);
  expect(requests.list()).toEqual([first, second]);
  hook("PostToolUse", "same", "second");
  expect(requests.list()).toEqual([first]);
  hook("PostToolUse", undefined, "second");
  expect(requests.list()).toEqual([first]);
  hook("PostToolUse", undefined, "first");
  expect(requests.list()).toEqual([]);
});

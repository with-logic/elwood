/** Explicit native IDs keep overlapping Claude hook decisions with their owners (PRD §5.10). */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { ClaudeHookResult } from "../../../src/claude/hooks/index.ts";
import { ClaudeQuestionHookGate } from "../../../src/claude/questions/hook-decisions.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { isClaudeHookInput } from "../../../src/claude/validate/input.ts";
import { fixture, registry } from "./helpers.ts";
import { validatedHookActivity } from "./hook-fixtures.ts";
import { composer, nativeHook } from "./lifecycle-helpers.ts";

function setup() {
  const requests = registry();
  const gate = new ClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests));
  const begin = (name: string, id: string) => {
    const hook = nativeHook(name, { tool_use_id: id, prompt_id: "same-turn" });
    gate.observe(hook);
    return (result?: ClaudeHookResult) => gate.resolveHookResult(hook.raw, result);
  };
  return { requests, gate, begin };
}

test.each([
  { behavior: "deny" },
  { behavior: "allow", updatedInput: { answers: { Color: "Amber" } } },
] as const)("C-QUESTION-03 B's permission $behavior cannot withdraw A before B's pre-tool hook", (result) => {
  const { requests, gate, begin } = setup();
  begin("PreToolUse", "A")();
  gate.render(fixture("questions"));
  const [original] = requests.list();
  expect(original).toBeDefined();
  begin("PermissionRequest", "B")(result);
  expect(requests.list()).toEqual([original]);
  begin("PreToolUse", "B")();
  gate.render(fixture("questions"));
  expect(requests.list()).toEqual([]);
  begin("PostToolUseFailure", "B")();
  gate.render(fixture("questions"));
  const [survivor] = requests.list();
  expect(survivor && requests.keyFor(survivor.id)).toBe("A");
  begin("PostToolUse", "A")();
  gate.render(composer());
  expect(gate.blocksInput()).toBe(false);
});

test("C-QUESTION-03 late permission resolution cannot authorize another identified pre-tool call", () => {
  const { requests, gate, begin } = setup();
  begin("PreToolUse", "A")();
  const resolveB = begin("PermissionRequest", "B");
  begin("PreToolUse", "B")();
  begin("PostToolUse", "B")();
  resolveB({ behavior: "allow" });
  expect(requests.list()).toEqual([]);
  gate.render(fixture("questions"));
  const [request] = requests.list();
  expect(request && requests.keyFor(request.id)).toBe("A");
});

test("C-QUESTION-03 conflicting IDs leave unresolved permission ownership to idle recovery", () => {
  const { requests, gate, begin } = setup();
  begin("PermissionRequest", "B")();
  begin("PreToolUse", "A")();
  begin("PostToolUse", "A")();
  const [request] = requests.list();
  expect(request && requests.keyFor(request.id)).toBe("B");
  expect(gate.blocksInput()).toBe(true);
  gate.expireIdleQuestions(() => {});
  expect(requests.list()).toEqual([]);
  expect(gate.blocksInput()).toBe(false);
});

test.each([
  false,
  true,
])("C-QUESTION-03 replay captured question hooks, permission first=%s", (permissionFirst) => {
  const { gate, requests } = setup();
  const hooks: unknown = JSON.parse(
    readFileSync(
      new URL("../../fixtures/claude-2.1.305/questions/hooks.json", import.meta.url),
      "utf8",
    ),
  );
  if (!(Array.isArray(hooks) && hooks.every(isClaudeHookInput)))
    throw new Error("Expected native Claude question hooks");
  const [pre, permission, post] = hooks;
  if (
    pre?.hook_event_name !== "PreToolUse" ||
    permission?.hook_event_name !== "PermissionRequest" ||
    post?.hook_event_name !== "PostToolUse"
  )
    throw new Error("Expected pre-tool, permission and completion hooks");
  expect(Object.hasOwn(permission, "tool_use_id")).toBe(false);
  const accept = (raw: typeof pre | typeof permission | typeof post) => {
    gate.observe(validatedHookActivity(raw));
    gate.resolveHookResult(raw, undefined);
  };
  accept(permissionFirst ? permission : pre);
  const [initial] = requests.list();
  accept(permissionFirst ? pre : permission);
  const [request] = requests.list();
  expect(request).toBeDefined();
  if (permissionFirst) expect(request).toBe(initial);
  accept(post);
  expect(requests.list()).toEqual([]);
  expect(gate.blocksInput()).toBe(false);
});

test("C-QUESTION-03 a cancellation callback may finish the indexed question before its hook returns", () => {
  const adapter = new ClaudeQuestionAdapter(registry());
  adapter.observe(nativeHook("PreToolUse", { prompt_id: "turn" }));
  adapter.observe(
    nativeHook("PostToolUseFailure", { prompt_id: "turn", is_interrupt: true }),
    () => {
      adapter.captureTurnEnd("turn").finish();
    },
  );
  expect(adapter.blocksInput()).toBe(false);
});

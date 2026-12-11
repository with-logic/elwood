/** Turn endings preserve the authority of independent caller callbacks (C-QUESTION-03). */
import { expect, test } from "vitest";
import { ClaudeQuestionHookGate } from "../../../src/claude/questions/hook-decisions.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { fixture, registry } from "./helpers.ts";
import { nativeHook } from "./lifecycle-helpers.ts";

function setup() {
  const requests = registry();
  return { requests, gate: new ClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests)) };
}

test("C-QUESTION-03 an identified ending retires only its own pending hook, while SessionEnd retires the rest", () => {
  const { gate } = setup();
  const first = nativeHook("PreToolUse", { prompt_id: "first", tool_use_id: "first-call" });
  const second = nativeHook("PreToolUse", { prompt_id: "second", tool_use_id: "second-call" });
  gate.observe(first);
  gate.observe(second);
  gate.captureTurnEnd("first").finish();
  expect(gate.blocksInput()).toBe(true);
  gate.observe({ ...nativeHook("SessionEnd"), hookEventName: "SessionEnd" });
  expect(gate.blocksInput()).toBe(false);
});

test("C-QUESTION-03 a retired permission handler cannot hide or withdraw an identical successor", () => {
  const { gate, requests } = setup();
  const old = nativeHook("PermissionRequest", { prompt_id: "old", tool_use_id: "old-call" });
  gate.observe(old);
  gate.observe(nativeHook("PostToolUseFailure", { prompt_id: "old", tool_use_id: "old-call" }));
  gate.captureTurnEnd("old").finish();
  const successor = nativeHook("PreToolUse", { prompt_id: "new", tool_use_id: "new-call" });
  gate.observe(successor);
  gate.resolveHookResult(successor.raw, undefined);
  gate.render(fixture("questions"));
  const [visible] = requests.list();
  expect(visible).toBeDefined();
  gate.resolveHookResult(old.raw, { behavior: "deny" });
  expect(requests.list()).toEqual([visible]);
});

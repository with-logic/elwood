/** Permission mirrors withdraw automation while preserving native correlation (PRD §6). */
import { expect, test } from "vitest";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import type { ElwoodQuestionEvent } from "../../../src/core/questions/types.ts";
import { definitions, fixture, frame, registry } from "./helpers.ts";
import { TestClaudeQuestionHookGate } from "./hook-bridge-helpers.ts";
import { nativeHook, nativeQuestions } from "./lifecycle-helpers.ts";

const decisions = [
  { behavior: "allow", updatedInput: { answers: { Color: "Amber" } } },
  { behavior: "deny" },
] as const;
test.each(
  [false, true].flatMap((exposed) => decisions.map((result) => ({ exposed, result }))),
)("C-QUESTION-03 matching ID-less PermissionRequest withdraws exposed=$exposed with $result.behavior", ({
  exposed,
  result,
}) => {
  const requests = registry();
  const gate = new TestClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests));
  const events: ElwoodQuestionEvent[] = [];
  requests.onEvent((event) => events.push(event));
  const pre = nativeHook();
  gate.observe(pre);
  gate.resolveHookResult(pre.raw, undefined);
  if (exposed) gate.render(fixture("questions"));
  const original = requests.list()[0];
  if (exposed) {
    expect(original).toBeDefined();
    expect(requests.keyFor(original!.id)).toBe("native");
    expect(original!.questions).toMatchObject(definitions);
  }
  const permission = nativeHook("PermissionRequest", { tool_use_id: undefined });
  gate.observe(permission);
  gate.resolveHookResult(permission.raw, result);
  gate.render(fixture("questions"));
  expect(requests.list()).toEqual([]);
  if (original) {
    expect(requests.get(original.id)).toBeUndefined();
    expect(requests.find("native")).toBe(original);
    expect(original.questions).toMatchObject(definitions);
  }
  expect(requests.hasPending()).toBe(exposed);
  expect(events).toEqual(
    exposed
      ? [
          expect.objectContaining({ phase: "raised", request: original }),
          expect.objectContaining({ phase: "closed", request: original, reason: "unavailable" }),
        ]
      : [],
  );
  const eventCount = events.length;
  expect(gate.observe(nativeHook("PostToolUse", { tool_use_id: "unrelated" }))).toBe(false);
  gate.render(frame("Waiting for native hook."));
  expect(gate.blocksInput()).toBe(true);
  expect(requests.hasPending()).toBe(exposed);
  if (original) expect(requests.find("native")).toBe(original);
  expect(events).toHaveLength(eventCount);
  expect(gate.observe(nativeHook("PostToolUse"))).toBe(true);
  gate.render(frame("Waiting for native hook."));
  expect(gate.blocksInput()).toBe(false);
  expect(requests.hasPending()).toBe(false);
  expect(requests.find("native")).toBeUndefined();
  expect(events).toHaveLength(eventCount);
});

test.each([
  {
    difference: "question metadata",
    prompt_id: "turn-A",
    questions: nativeQuestions.map((question) => ({
      ...question,
      header: `${question.header} changed`,
    })),
  },
  { difference: "prompt identity", prompt_id: "turn-B", questions: nativeQuestions },
])("C-QUESTION-03 an ID-less permission denial with different $difference leaves the original picker answerable", ({
  prompt_id,
  questions,
}) => {
  const requests = registry();
  const gate = new TestClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests));
  const pre = nativeHook("PreToolUse", { prompt_id: "turn-A" });
  gate.observe(pre);
  gate.resolveHookResult(pre.raw, undefined);
  gate.render(fixture("questions"));
  const [original] = requests.list();
  expect(original?.questions).toMatchObject(definitions);

  const other = { tool_use_id: undefined, prompt_id, tool_input: { questions } };
  const permission = nativeHook("PermissionRequest", other);
  gate.observe(permission);
  gate.resolveHookResult(permission.raw, { behavior: "deny" });
  expect(requests.list()).toEqual([original]);

  gate.observe(nativeHook("PostToolUseFailure", other));
  gate.render(fixture("questions"));
  expect(requests.list()).toEqual([original]);
  expect(requests.get(original!.id)).toBe(original);
});

test.each([
  ["PreToolUse", "PermissionRequest", undefined, "/same-transcript"],
  ["PermissionRequest", "PreToolUse", undefined, "/same-transcript"],
  ["PreToolUse", "PermissionRequest", "identified", "/different-transcript"],
  ["PermissionRequest", "PreToolUse", "identified", "/different-transcript"],
] as const)("C-QUESTION-01 retains both %s and %s owners across an ambiguous completion, first tool ID=%s", (first, second, firstId, secondPath) => {
  const adapter = new ClaudeQuestionAdapter(registry());
  const gate = new TestClaudeQuestionHookGate(adapter);
  const shared = { prompt_id: "turn", tool_use_id: undefined };
  for (const hook of [
    nativeHook(first, { ...shared, transcript_path: "/same-transcript", tool_use_id: firstId }),
    nativeHook(second, { ...shared, transcript_path: secondPath }),
  ]) {
    gate.observe(hook);
    gate.resolveHookResult(hook.raw, undefined);
  }
  const owners = [...adapter.hooks.candidates.values()];
  expect(owners).toHaveLength(2);
  expect(gate.blocksInput()).toBe(true);
  expect(gate.observe(nativeHook("PostToolUseFailure", shared))).toBe(false);
  expect([...adapter.hooks.candidates.values()]).toEqual(owners);
  expect(gate.blocksInput()).toBe(true);
});

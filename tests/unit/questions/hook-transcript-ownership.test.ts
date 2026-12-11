/** Replayed Claude transcript ownership with bridged caller hooks (PRD §5.10). */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { isClaudeHookInput } from "../../../src/claude/validate/input.ts";
import { fixture } from "./helpers.ts";
import { validatedHookActivity } from "./hook-fixtures.ts";
import { ownershipHarness, transcriptResult } from "./hook-transcript-helpers.ts";
import { nativeHook, singleQuestionToolInput } from "./lifecycle-helpers.ts";

test("a recorded permission-first mirror learns both the tool ID and the watched transcript", () => {
  const capture: unknown = JSON.parse(
    readFileSync(
      new URL("../../fixtures/claude-2.1.305/questions/hooks.json", import.meta.url),
      "utf8",
    ),
  );
  if (!(Array.isArray(capture) && capture.every(isClaudeHookInput)))
    throw new Error("Invalid question recording");
  const [pre, permission] = capture;
  if (
    pre?.hook_event_name !== "PreToolUse" ||
    !pre.tool_use_id ||
    permission?.hook_event_name !== "PermissionRequest"
  )
    throw new Error("Expected a recorded permission mirror");
  expect(Object.hasOwn(permission, "tool_use_id")).toBe(false);
  const { gate, requests, events, allow } = ownershipHarness();
  allow(validatedHookActivity(permission));
  gate.render(fixture("questions"));
  const [original] = requests.list();
  expect(original).toBeDefined();
  allow(validatedHookActivity({ ...pre, transcript_path: "/question" }));
  expect(gate.observe(transcriptResult(pre.tool_use_id, undefined, "/other"))).toBe(false);
  expect(gate.observe(transcriptResult(pre.tool_use_id, undefined, "/question", false))).toBe(
    false,
  );
  expect(requests.list()).toEqual([original]);
  expect(gate.observe(transcriptResult(pre.tool_use_id))).toBe(true);
  expect(gate.observe(transcriptResult(pre.tool_use_id))).toBe(false);
  expect(events).toEqual([
    expect.objectContaining({ phase: "raised", request: original }),
    expect.objectContaining({ phase: "closed", request: original, reason: "cancelled" }),
  ]);
});

test("a tagged failed result closes only its live turn when two calls share the native tool ID", () => {
  const { gate, requests, allow } = ownershipHarness();
  allow(nativeHook("PreToolUse", { prompt_id: "first" }));
  gate.render(fixture("questions"));
  const [first] = requests.list();
  allow(nativeHook("PreToolUse", { prompt_id: "second", tool_input: singleQuestionToolInput }));
  gate.render(fixture("freeform-questions"));
  const both = requests.list();
  expect(both.map((request) => request.questions[0]?.prompt)).toEqual([
    "Which test color?",
    singleQuestionToolInput.questions[0]!.question,
  ]);
  expect(gate.observe(transcriptResult("native"))).toBe(false);
  expect(requests.list()).toEqual(both);
  expect(gate.observe(transcriptResult("native", "second"))).toBe(true);
  expect(requests.list()).toEqual([first]);
  expect(gate.observe(transcriptResult("native", "first"))).toBe(true);
  expect(requests.list()).toEqual([]);
});

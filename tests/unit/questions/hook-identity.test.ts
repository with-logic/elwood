/** Match Claude question endings and deferred permissions to the original call (PRD §5.10). */
import { expect, test } from "vitest";
import { claudeTurnFailureActivity } from "../../../src/claude/hooks/stop-failure.ts";
import { ClaudeQuestionHookGate } from "../../../src/claude/questions/hook-decisions.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { registry } from "./helpers.ts";
import { nativeHook, singleQuestionToolInput } from "./lifecycle-helpers.ts";

function setup() {
  const requests = registry();
  return { requests, gate: new ClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests)) };
}

test("C-QUESTION-03 a late permission outcome cannot publish its same-content successor", () => {
  const { gate, requests } = setup();
  const old = nativeHook("PermissionRequest");
  gate.observe(old);
  gate.observe(nativeHook("PostToolUseFailure"));
  const next = nativeHook("PreToolUse", { tool_use_id: "next" });
  gate.observe(next);
  gate.resolveHookResult(next.raw, undefined);
  gate.resolveHookResult(old.raw, undefined);
  expect(requests.list()).toEqual([]);
  expect(gate.hasHookHold).toBe(true);
});

test("C-QUESTION-03 exact permission identity selects between identical definitions", () => {
  const { gate, requests } = setup();
  for (const event of [
    nativeHook(),
    nativeHook("PreToolUse", { tool_use_id: "other" }),
    nativeHook("PermissionRequest", { tool_use_id: "other" }),
  ]) {
    gate.observe(event);
    gate.resolveHookResult(event.raw, undefined);
  }
  const [request] = requests.list();
  expect(request && requests.keyFor(request.id)).toBe("other");
});

test("C-QUESTION-03 a mirror supplies the prompt ID when its pre-tool hook has none", () => {
  const { gate, requests } = setup();
  for (const event of [nativeHook(), nativeHook("PermissionRequest", { prompt_id: "active" })]) {
    gate.observe(event);
    gate.resolveHookResult(event.raw, undefined);
  }
  const failure = claudeTurnFailureActivity("s", {
    session_id: "s",
    cwd: "/",
    transcript_path: "",
    hook_event_name: "StopFailure",
    prompt_id: "earlier",
  });
  gate.observe(failure);
  expect(requests.list()).toHaveLength(1);
  gate.observe({ ...failure, turnId: "active" });
  expect(requests.list()).toEqual([]);
});

test("C-QUESTION-03 a permission rewrite or empty question set cannot publish an obsolete question", () => {
  const { gate, requests } = setup();
  const empty = nativeHook("PermissionRequest", { tool_input: { questions: [] } });
  gate.observe(empty);
  gate.resolveHookResult(empty.raw, undefined);
  expect(gate.hasHookHold).toBe(false);
  const event = nativeHook("PermissionRequest");
  gate.observe(event);
  gate.resolveHookResult(event.raw, { behavior: "allow", updatedInput: singleQuestionToolInput });
  expect(requests.list()).toEqual([]);
});

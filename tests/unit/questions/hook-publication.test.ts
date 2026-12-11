/** Hook-first question discovery and native answer authority (PRD §5.10, C-QUESTION-03). */
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeQuestionHookGate } from "../../../src/claude/questions/hook-decisions.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { fixture, frame, registry } from "./helpers.ts";
import { composer, nativeHook, singleQuestionToolInput } from "./lifecycle-helpers.ts";
import { scriptedQuestionIo } from "./scripted-io-helpers.ts";

afterEach(() => vi.useRealTimers());

function setup() {
  const requests = registry();
  const holdChanged = vi.fn();
  const gate = new ClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests), holdChanged);
  return { gate, requests, holdChanged };
}

test("matching caller decisions publish before paint and only native closure releases the hold", () => {
  const { gate, requests, holdChanged } = setup();
  const pre = nativeHook();
  const permission = nativeHook("PermissionRequest", { tool_use_id: undefined });
  gate.observe(pre);
  gate.observe(permission);
  gate.resolveHookResult(permission.raw, undefined);
  expect(holdChanged.mock.calls).toEqual([[true, undefined]]);
  expect(requests.list()).toEqual([]);
  gate.resolveHookResult(pre.raw, undefined);
  const [request] = requests.list();
  expect(request).toBeDefined();
  gate.render(fixture("questions"));
  gate.render(composer());
  gate.observe(nativeHook("PostToolUse", { tool_use_id: "unrelated" }));
  expect(requests.list()).toEqual([request]);
  expect(gate.hasHookHold).toBe(true);
  gate.observe(nativeHook("PostToolUseFailure"));
  expect(requests.list()).toEqual([]);
  expect(holdChanged.mock.calls).toEqual([
    [true, undefined],
    [false, undefined],
  ]);
});

test("a replacement hook retains caller authority through a reentrant throwing close observer", () => {
  const { gate, requests } = setup();
  const original = nativeHook("PermissionRequest", { tool_input: singleQuestionToolInput });
  const replacement = nativeHook("PreToolUse");
  const panel = fixture("questions");
  gate.observe(original);
  gate.resolveHookResult(original.raw, undefined);
  expect(requests.list()).toHaveLength(1);

  const duringClose = vi.fn();
  requests.onEvent((event) => {
    if (event.phase !== "closed") return;
    gate.render(panel);
    duringClose(requests.list());
    throw new Error("close observer failed");
  });

  expect(() => gate.observe(replacement)).toThrow("A question lifecycle observer failed.");
  expect(duringClose).toHaveBeenCalledExactlyOnceWith([]);
  expect(gate.hasHookHold).toBe(true);
  gate.resolveHookResult(replacement.raw, { permissionDecision: "deny" });
  expect(gate.hasHookHold).toBe(false);
  gate.render(panel);
  expect(requests.list()).toEqual([]);
});

test("an ambiguous or malformed permission cannot publish hook-only authority", () => {
  const { gate, requests } = setup();
  for (const hook of [
    nativeHook(),
    nativeHook("PreToolUse", { tool_use_id: "second" }),
    nativeHook("PermissionRequest", { tool_use_id: undefined }),
    nativeHook("PermissionRequest", { tool_input: {} }),
  ]) {
    gate.observe(hook);
    gate.resolveHookResult(hook.raw, undefined);
  }
  expect(requests.list()).toEqual([]);
  expect(gate.hasHookHold).toBe(true);
});

test("StopFailure releases the input hold and invalidates late permission decisions", () => {
  const { gate, requests } = setup();
  const permission = nativeHook("PermissionRequest", { prompt_id: "current" });
  gate.observe(permission);
  gate.captureTurnEnd("old", "failed").finish();
  expect(gate.hasHookHold).toBe(true);
  gate.captureTurnEnd("current", "failed").finish();
  gate.resolveHookResult(permission.raw, undefined);
  expect(gate.hasHookHold).toBe(false);
  expect(gate.blocksInput()).toBe(false);
  expect(requests.list()).toEqual([]);
});

test("an answer started before paint waits for the matching frame and its input grace", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const { gate, requests } = setup();
  const permission = nativeHook("PermissionRequest", { tool_input: singleQuestionToolInput });
  gate.observe(permission);
  gate.resolveHookResult(permission.raw, undefined);
  const panel = fixture("freeform-questions");
  const unrelated = frame("A different prompt");
  const { io, writes } = scriptedQuestionIo(panel, []);
  const request = requests.list()[0]!;
  const painted = Promise.withResolvers<typeof panel>();
  const answer = gate.answer(request, [{ optionIndexes: [0] }], {
    ...io,
    wait: async (matches) => {
      gate.render(unrelated);
      expect(matches(unrelated)).toBe(false);
      const fresh = await painted.promise;
      expect(matches(fresh)).toBe(true);
      return fresh;
    },
  });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(writes).toEqual([]);
  gate.render(panel);
  painted.resolve(panel);
  await vi.advanceTimersByTimeAsync(1_499);
  expect(writes).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await answer;
  expect(writes).toEqual(["\r"]);
});

test("expiring an idle question preserves a successor raised by a close listener", () => {
  const { gate, requests, holdChanged } = setup();
  const first = nativeHook("PermissionRequest");
  const original = nativeHook("PermissionRequest", { tool_use_id: "successor" });
  const successor = nativeHook("PermissionRequest", { tool_use_id: "successor" });
  for (const event of [first, original]) {
    gate.observe(event);
    gate.resolveHookResult(event.raw, undefined);
  }
  const [firstRequest] = requests.list();
  requests.onEvent((event) => {
    if (event.phase === "closed" && event.request === firstRequest) {
      gate.observe(nativeHook("PostToolUse", { tool_use_id: "successor" }));
      gate.observe(successor);
      gate.resolveHookResult(successor.raw, undefined);
    }
  });
  const warn = vi.fn();
  gate.expireIdleQuestions(warn);
  const [request] = requests.list();
  expect(requests.keyFor(request!.id)).toBe("successor");
  expect(gate.hasHookHold).toBe(true);
  expect(holdChanged).not.toHaveBeenCalledWith(false, "expired");
  expect(warn).toHaveBeenCalledOnce();
});

test("C-QUESTION-03 clearing a PreToolUse-only panel reports the composer ending", () => {
  const { gate, requests, holdChanged } = setup();
  const pre = nativeHook();
  gate.observe(pre);
  gate.resolveHookResult(pre.raw, undefined);
  gate.render(fixture("questions"));
  expect(requests.list()).toHaveLength(1);
  gate.render(composer());
  expect(requests.list()).toEqual([]);
  expect(holdChanged.mock.calls).toEqual([
    [true, undefined],
    [false, "composer"],
  ]);
});

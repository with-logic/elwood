/** Caller outcomes and anonymous Claude panels must agree before any key is dispatched (C-QUESTION-03). */
import { afterEach, expect, test, vi } from "vitest";
import type { ClaudeHookEventName } from "../../../src/claude/hooks/names.ts";
import { ClaudeQuestionHookGate } from "../../../src/claude/questions/hook-decisions.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import * as questionScreen from "../../../src/claude/questions/screen.ts";
import { fixture, frame, registry } from "./helpers.ts";
import { composer, nativeHook, singleQuestionToolInput } from "./lifecycle-helpers.ts";
import { scriptedQuestionIo } from "./scripted-io-helpers.ts";

afterEach(() => vi.useRealTimers());

function setup() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const requests = registry();
  const gate = new ClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests));
  const hook = (name: ClaudeHookEventName, prompt_id: string) =>
    nativeHook(name, { prompt_id, tool_input: singleQuestionToolInput });
  const original = hook("PermissionRequest", "first");
  gate.observe(original);
  gate.resolveHookResult(original.raw, undefined);
  const initial = fixture("freeform-questions");
  gate.render(initial);
  vi.advanceTimersByTime(1_500);
  const [request] = requests.list();
  const rival = hook("PreToolUse", "second");
  return { gate, requests, request: request!, initial, rival, hook };
}

test("a pending successor that reuses a tool ID withholds its predecessor's panel until native disambiguation", () => {
  const { gate, requests, request, initial, rival, hook } = setup();
  expect(gate.observe(rival)).toBe(true);
  gate.render(initial);
  expect(requests.list()).toEqual([]);
  expect(requests.get(request.id)).toBeUndefined();
  gate.observe(hook("PostToolUseFailure", "second"));
  gate.render(initial);
  const [restored] = requests.list();
  expect(restored?.questions[0]?.prompt).toBe(request.questions[0]?.prompt);
  expect(restored?.id).not.toBe(request.id);
  expect(requests.get(request.id)).toBeUndefined();
});

test.each([
  false,
  true,
])("an ambiguous successor arriving at dispatch prevents the next key, earlier staging=%s", async (staged) => {
  const { gate, request, initial, rival } = setup();
  const moved = frame(
    initial.text.replace("❯ 1.", "  1.").replace("  2. Detailed", "❯ 2. Detailed"),
  );
  const { io, writes } = scriptedQuestionIo(initial, [moved]);
  const answer = gate.answer(request, [{ optionIndexes: [staged ? 1 : 0] }], {
    ...io,
    write: (input, matches, onDispatch, effect) => {
      if (input === "\r") gate.observe(rival); // No intervening repaint.
      return io.write(input, matches, onDispatch, effect);
    },
  });
  await expect(answer).rejects.toThrow("Native write was not authorized");
  expect(writes).toEqual(staged ? ["\x1b[B"] : []);
});

test("ambiguity after a staged write cannot reauthorize the same native call", async () => {
  const { gate, requests, request, initial, rival, hook } = setup();
  const { io } = scriptedQuestionIo(initial, []);
  await expect(gate.answer(request, [{ optionIndexes: [1] }], io)).rejects.toThrow(
    "Unexpected native wait stage",
  );
  gate.observe(rival);
  gate.render(initial);
  expect(requests.list()).toEqual([]);
  gate.observe(hook("PostToolUseFailure", "second"));
  gate.render(initial);
  expect(requests.list()).toEqual([]);
  expect(requests.find("native")).toBe(request);
});

test("settling a permission cannot republish over a still ambiguous panel", () => {
  const { gate, requests, initial, hook } = setup();
  const pending = hook("PermissionRequest", "second");
  gate.observe(pending);
  gate.render(initial);
  gate.resolveHookResult(pending.raw, undefined);
  expect(requests.list()).toEqual([]);
  gate.observe(hook("PostToolUse", "first"));
  gate.render(initial);
  expect(requests.list()).toHaveLength(1);
});

test("a pending call with a different panel cannot block a uniquely matched answer key", async () => {
  const { gate, request, initial } = setup();
  const different = nativeHook("PermissionRequest", { prompt_id: "other" });
  gate.observe(different);
  const { io, writes } = scriptedQuestionIo(initial, []);
  await gate.answer(request, [{ optionIndexes: [0] }], io);
  expect(writes).toEqual(["\r"]);
});

test("a reentrant close observer can disambiguate the panel before another retirement", () => {
  const { gate, requests, initial, hook, request } = setup();
  const second = hook("PermissionRequest", "second");
  gate.observe(second);
  gate.resolveHookResult(second.raw, undefined);
  requests.onEvent((event) => {
    if (event.phase === "closed" && event.request === request) {
      gate.observe(hook("PostToolUseFailure", "second"));
      gate.render(initial);
    }
  });
  gate.render(initial);
  const [current] = requests.list();
  expect(current?.questions[0]?.prompt).toBe(request.questions[0]?.prompt);
  expect(current?.id).not.toBe(request.id);
});

test("a pending rival can also own the final review before the submitting Enter", () => {
  const requests = registry();
  const gate = new ClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests));
  const accepted = nativeHook("PermissionRequest", { prompt_id: "first" });
  gate.observe(accepted);
  gate.resolveHookResult(accepted.raw, undefined);
  expect(requests.list()).toHaveLength(1);
  gate.observe(nativeHook("PreToolUse", { prompt_id: "second" }));
  gate.render(fixture("review"));
  expect(requests.list()).toEqual([]);
});

test("C-QUESTION-03 idle frames skip per-call panel parsing while a competing hook is pending", () => {
  const { gate, requests, request, initial, rival } = setup();
  gate.observe(rival);
  const parse = vi.spyOn(questionScreen, "parseClaudeQuestionScreen");
  try {
    gate.render(composer());
    expect(parse).not.toHaveBeenCalled();
    expect(requests.list()).toEqual([request]);
    gate.render(initial);
    expect(requests.list()).toEqual([]);
  } finally {
    parse.mockRestore();
  }
});

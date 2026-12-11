/** Native dismissal, turn identity, and bounded fallback for Claude question closure (PRD §5.10). */
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeQuestionHookGate } from "../../../src/claude/questions/hook-decisions.ts";
import { ClaudeQuestionIdleRecovery } from "../../../src/claude/questions/idle-recovery.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { registry } from "./helpers.ts";
import { nativeHook } from "./lifecycle-helpers.ts";

afterEach(() => vi.useRealTimers());

function request() {
  const requests = registry();
  const gate = new ClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests));
  const ask = (id: string, prompt: string) => {
    const event = nativeHook("PermissionRequest", { tool_use_id: id, prompt_id: prompt });
    gate.observe(event);
    gate.resolveHookResult(event.raw, undefined);
  };
  return { requests, gate, ask };
}

test("C-QUESTION-03 only a matching transcript error result cancels a pending Claude question", () => {
  const { requests, gate, ask } = request();
  ask("native", "first");
  const event = {
    ...nativeHook(),
    source: "transcript",
    kind: "tool_result",
    toolUseId: "native",
  } as const;
  const emit = (raw: unknown) => gate.observe({ ...event, raw });
  const matched = { type: "tool_result", tool_use_id: "native", is_error: true };
  const result = (block: unknown) => ({ message: { content: [block] } });
  expect(emit({})).toBe(false);
  expect(emit(result({ ...matched, type: "other" }))).toBe(false);
  expect(emit(result({ ...matched, tool_use_id: "else" }))).toBe(false);
  expect(emit(result({ ...matched, is_error: false }))).toBe(false);
  const original = requests.list()[0]!;
  expect(requests.get(original.id)).toBe(original);
  expect(emit(result(matched))).toBe(true);
  expect(emit(result(matched))).toBe(false);
  expect(requests.list()).toEqual([]);
});

test("C-QUESTION-03 a delayed Stop can retire only its captured generation and prompt", () => {
  const { gate, requests, ask } = request();
  ask("first", "old");
  const finish = gate.captureTurnEnd("old").finish;
  gate.observe(nativeHook("PostToolUseFailure", { tool_use_id: "first" }));
  ask("first", "new");
  finish();
  expect(requests.list()).toHaveLength(1);
  gate.captureTurnEnd("old").finish();
  expect(requests.list()).toHaveLength(1);
  gate.captureTurnEnd("new").finish();
  expect(requests.list()).toEqual([]);
});

test("C-QUESTION-03 the missing-result deadline requires continuous idle evidence and rechecks at expiry", () => {
  vi.useFakeTimers();
  let idle = true;
  const release = vi.fn();
  const recovery = new ClaudeQuestionIdleRecovery(() => idle, release);
  recovery.refresh(true);
  vi.advanceTimersByTime(29_999);
  idle = false;
  recovery.refresh(true);
  vi.advanceTimersByTime(30_000);
  expect(release).not.toHaveBeenCalled();
  idle = true;
  recovery.refresh(true);
  idle = false;
  vi.advanceTimersByTime(30_000);
  expect(release).not.toHaveBeenCalled();
  idle = true;
  recovery.refresh(true);
  vi.advanceTimersByTime(15_000);
  recovery.refresh(true);
  vi.advanceTimersByTime(14_999);
  expect(release).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(release).toHaveBeenCalledOnce();
});

test("C-QUESTION-03 a Stop disarms the idle deadline even if the question close observer throws", () => {
  vi.useFakeTimers();
  const expire = vi.fn();
  const requests = registry();
  const gate = new ClaudeQuestionHookGate(
    new ClaudeQuestionAdapter(requests),
    undefined,
    new ClaudeQuestionIdleRecovery(() => true, expire),
  );
  const event = nativeHook("PermissionRequest");
  gate.observe(event);
  gate.resolveHookResult(event.raw, undefined);
  requests.onEvent(() => {
    throw new Error("close failed");
  });
  expect(gate.captureTurnEnd(undefined).finish).toThrow();
  expect(requests.list()).toEqual([]);
  vi.advanceTimersByTime(30_000);
  expect(expire).not.toHaveBeenCalled();
});

test("C-QUESTION-03 a pending hook and an already closed question cannot produce a timeout warning", () => {
  const { gate, requests } = request();
  const event = nativeHook("PermissionRequest");
  const warned = vi.fn();
  gate.observe(event);
  gate.expireIdleQuestions(warned);
  gate.resolveHookResult(event.raw, undefined);
  expect(requests.list()).toHaveLength(1);
  gate.captureTurnEnd(undefined).finish();
  gate.expireIdleQuestions(warned);
  expect(warned).not.toHaveBeenCalled();
});

test("C-QUESTION-03 timeout tells an active answer that Elwood made the close decision", () => {
  const { gate, requests, ask } = request();
  ask("native", "turn");
  const [active] = requests.list();
  const close = vi.fn();
  const warned = vi.fn();
  requests.onClose(close);
  gate.expireIdleQuestions(warned);
  expect(close).toHaveBeenCalledExactlyOnceWith(active!.id, "unavailable", true);
  expect(warned).toHaveBeenCalledOnce();
});

/** Exact native authorship, bounded confirmation, and prompt fallback (PRD §5.4, C-API-74). */
import { afterEach, expect, test, vi } from "vitest";
import { TaskPromptOrigins } from "../../src/claude/transcript/task-prompt-origins.ts";
import { nativeUser } from "./claude-transcript-helpers.ts";

const path = "/transcript.jsonl";
const turnId = "active";
const text = "<task-notification>background fixture</task-notification>";
const task = {
  ...nativeUser(turnId, text),
  promptSource: "system",
  origin: { kind: "task-notification" },
};
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("C-API-74 only a committed exact match proves harness authorship", () => {
  vi.useFakeTimers();
  const origins = new TaskPromptOrigins();
  const publish = vi.fn();
  origins.stage(path, turnId, text, publish)!(false);
  origins.observe(path, turnId, task, false);
  origins.observe(path, undefined, task, true);
  origins.observe(path, turnId, "{}", true);
  origins.observe(path, turnId, { ...task, promptId: "wrong" }, true);
  origins.observe("relative.jsonl", turnId, task, true);
  origins.observe("/other.jsonl", turnId, task, true);
  origins.observe(path, turnId, { ...task, isMeta: true }, true);
  origins.observe(path, turnId, { ...task, message: { content: "different text" } }, true);
  expect(publish).not.toHaveBeenCalled();
  origins.observe(path, turnId, task, true);
  expect(publish.mock.calls).toEqual([[true]]);
  origins.observe(path, turnId, { ...task, promptSource: "typed" }, true);
  expect(publish.mock.calls).toEqual([[true]]);
});

test.each([
  { source: "typed", origin: { kind: "task-notification" } },
  { source: "system", origin: undefined },
  { source: "system", origin: { kind: "human" } },
])("C-API-74 $source metadata with $origin falls back to the ordinary message", ({
  source,
  origin,
}) => {
  const origins = new TaskPromptOrigins();
  const publish = vi.fn();
  const finish = origins.stage(path, turnId, text, publish)!;
  origins.observe(path, turnId, { ...task, promptSource: source, origin }, true);
  expect(publish).not.toHaveBeenCalled();
  finish(false);
  expect(publish.mock.calls).toEqual([[false]]);
});

test("C-API-74 the confirmation budget starts when the hook completes", async () => {
  vi.useFakeTimers();
  const origins = new TaskPromptOrigins();
  const publish = vi.fn();
  const finish = origins.stage(path, turnId, text, publish)!;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(publish).not.toHaveBeenCalled();
  finish(false);
  await vi.advanceTimersByTimeAsync(999);
  expect(publish).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(publish.mock.calls).toEqual([[false]]);
});

test("C-API-74 late data cannot confirm while the deadline callback is still waiting", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const origins = new TaskPromptOrigins();
  const publish = vi.fn();
  origins.stage(path, turnId, text, publish)!(false);
  clock.mockReturnValue(1_001);
  origins.observe(path, turnId, task, true);
  expect(publish.mock.calls).toEqual([[false]]);
});

test.each([true, false])("C-API-74 early confirmation respects blocked=%s", (blocked) => {
  const origins = new TaskPromptOrigins();
  const publish = vi.fn();
  const finish = origins.stage(path, turnId, text, publish)!;
  origins.observe(path, turnId, task, true);
  finish(blocked);
  expect(publish.mock.calls).toEqual([[!blocked]]);
});

test("C-API-74 repeated prompt identity preserves both ordinary presentations", () => {
  const origins = new TaskPromptOrigins();
  const first = vi.fn();
  const finish = origins.stage(path, turnId, text, first)!;
  const duplicate = vi.fn();
  expect(origins.stage(path, turnId, text, duplicate)).toBeUndefined();
  expect(first.mock.calls).toEqual([[false]]);
  finish(false);
  origins.observe(path, turnId, task, true);
  expect(first.mock.calls).toEqual([[false]]);
  expect(duplicate).not.toHaveBeenCalled();
});

test("C-API-74 distinct prompts can be pending under the same native ID", () => {
  vi.useFakeTimers();
  const origins = new TaskPromptOrigins();
  const genuine = vi.fn();
  const human = vi.fn();
  const lookalike = "<task-notification>caller text</task-notification>";
  origins.stage(path, turnId, text, genuine)!(false);
  origins.stage(path, turnId, lookalike, human)!(false);
  expect(genuine).not.toHaveBeenCalled();
  origins.observe(
    path,
    turnId,
    {
      ...nativeUser(turnId, lookalike),
      promptSource: "typed",
      origin: { kind: "human" },
    },
    true,
  );
  origins.observe(path, turnId, task, true);
  expect(human.mock.calls).toEqual([[false]]);
  expect(genuine.mock.calls).toEqual([[true]]);
});

test("C-API-74 only bounded notification candidates are retained", () => {
  const origins = new TaskPromptOrigins();
  const publish = vi.fn();
  for (const prompt of ["message", "<task-notification>"]) {
    expect(origins.stage(path, turnId, prompt, publish)).toBeUndefined();
  }
  expect(origins.stage("relative.jsonl", turnId, text, publish)).toBeUndefined();
  for (let index = 0; index < 64; index++) {
    expect(origins.stage(path, String(index), text, publish)).toBeTypeOf("function");
  }
  expect(origins.stage(path, "beyond limit", text, publish)).toBeUndefined();
  origins.flush("/other.jsonl");
  expect(publish).not.toHaveBeenCalled();
  origins.flush(path);
  expect(publish).toHaveBeenCalledTimes(64);
});

test("C-API-74 the candidate limit includes exactly 65,536 UTF-8 bytes", () => {
  const origins = new TaskPromptOrigins();
  const publish = vi.fn();
  const padding = 65_536 - Buffer.byteLength(text);
  const atLimit = text + "Ω".repeat(Math.floor(padding / 2)) + "x".repeat(padding % 2);
  expect(Buffer.byteLength(atLimit)).toBe(65_536);
  expect(origins.stage(path, turnId, atLimit, publish)).toBeTypeOf("function");
  expect(origins.stage(path, turnId, `${atLimit}x`, publish)).toBeUndefined();
});

test("C-API-74 reentrant final flush delivers each pending message once", () => {
  const origins = new TaskPromptOrigins();
  const first = vi.fn(() => origins.flush());
  const second = vi.fn();
  origins.stage(path, "first", text, first);
  origins.stage(path, "second", text, second);
  origins.flush();
  expect(first.mock.calls).toEqual([[false]]);
  expect(second.mock.calls).toEqual([[false]]);
});

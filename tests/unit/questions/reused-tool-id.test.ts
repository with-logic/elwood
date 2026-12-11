/** Replayed native results must identify the owner of a reused Claude tool ID (PRD §5.10). */
import { expect, test, vi } from "vitest";
import { ClaudeQuestionHookGate } from "../../../src/claude/questions/hook-decisions.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { registry } from "./helpers.ts";
import { nativeHook } from "./lifecycle-helpers.ts";

function setup() {
  const requests = registry();
  const gate = new ClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests));
  const ask = (id: string | undefined, promptId?: string) => {
    const hook = nativeHook("PermissionRequest", { tool_use_id: id, prompt_id: promptId });
    gate.observe(hook);
    gate.resolveHookResult(hook.raw, undefined);
  };
  return { requests, gate, ask };
}

function failedResult(id: string, turnId?: string) {
  return {
    ...nativeHook(),
    source: "transcript",
    kind: "tool_result",
    toolUseId: id,
    ...(turnId === undefined ? {} : { turnId }),
    raw: { message: { content: [{ type: "tool_result", tool_use_id: id, is_error: true }] } },
  } as const;
}

test("C-QUESTION-03 a delayed result without a turn cannot cancel the successor using that tool ID", () => {
  const { requests, gate, ask } = setup();
  ask("same", "old");
  expect(gate.observe(failedResult("same"))).toBe(true);
  ask("same", "new");
  const [successor] = requests.list();
  expect(successor).toBeDefined();
  expect(gate.observe(failedResult("same"))).toBe(false);
  expect(gate.observe(nativeHook("PostToolUseFailure", { tool_use_id: "same" }))).toBe(false);
  expect(gate.observe(failedResult("same", "old"))).toBe(false);
  expect(requests.list()).toEqual([successor]);
  expect(gate.blocksInput()).toBe(true);
  expect(gate.observe(failedResult("same", "new"))).toBe(true);
  expect(gate.blocksInput()).toBe(false);
});

test("repeated tool and prompt IDs cannot distinguish a replay from the current call", () => {
  const { gate, ask } = setup();
  for (const turn of ["one", "two", "three"]) {
    ask("same", turn);
    expect(gate.observe(failedResult("same", turn))).toBe(true);
  }
  ask("same", "one");
  expect(gate.observe(failedResult("same", "one"))).toBe(false);
  expect(gate.observe(nativeHook("PostToolUse", { tool_use_id: "same", prompt_id: "one" }))).toBe(
    false,
  );
  expect(gate.blocksInput()).toBe(true);
  gate.captureTurnEnd("one").finish();
  expect(gate.blocksInput()).toBe(false);
});

test("a tagged result cannot close an unidentified successor under a retired tool ID", () => {
  const { gate, ask } = setup();
  ask("same", "old");
  expect(gate.observe(failedResult("same"))).toBe(true);
  ask("same");
  expect(gate.observe(failedResult("same", "old"))).toBe(false);
  expect(gate.observe(failedResult("same", "unrelated"))).toBe(false);
  expect(gate.blocksInput()).toBe(true);
});

test("an unknown retired turn can still own a delayed result carrying a prompt ID", () => {
  const { gate, ask } = setup();
  ask("same");
  expect(gate.observe(failedResult("same"))).toBe(true);
  ask("same", "new");
  expect(gate.observe(failedResult("same", "new"))).toBe(false);
  expect(gate.blocksInput()).toBe(true);
});

test("a call with no native tool ID leaves the next tool ID unambiguous", () => {
  const { gate, ask } = setup();
  ask(undefined, "old");
  expect(gate.observe(nativeHook("PostToolUse", { tool_use_id: undefined }))).toBe(true);
  ask("fresh", "new");
  expect(gate.observe(failedResult("fresh"))).toBe(true);
});

test("a batched transcript indexes each block once across multiple result deliveries", () => {
  const { requests, gate, ask } = setup();
  const ids = ["keep", "first", "second"];
  const readId = vi.fn((id: string) => id);
  const raw = {
    message: {
      content: [
        { type: "tool_result", is_error: true },
        ...ids.map((id) => ({
          type: "tool_result",
          get tool_use_id() {
            return readId(id);
          },
          is_error: id !== "keep",
        })),
      ],
    },
  };
  for (const id of ids) ask(id, "turn");
  for (const id of ids) expect(gate.observe({ ...failedResult(id), raw })).toBe(id !== "keep");
  expect(requests.list()).toHaveLength(1);
  expect(readId.mock.calls.length).toBeLessThanOrEqual(ids.length);
});

test.each([
  "count",
  "tool ID length",
  "prompt ID length",
])("retired %s overflow leaves closure to stronger native evidence", (bound) => {
  const { gate, ask } = setup();
  const ids =
    bound === "count"
      ? Array.from({ length: 1025 }, (_, i) => `tool-${i}`)
      : [bound === "tool ID length" ? "x".repeat(1025) : "tool"];
  const old = bound === "prompt ID length" ? "x".repeat(1025) : "old";
  for (const id of ids) {
    ask(id, old);
    expect(gate.observe(failedResult(id, old))).toBe(true);
  }
  const id = ids[0]!;
  ask(id, "new");
  expect(gate.observe(failedResult(id))).toBe(false);
  expect(gate.observe(failedResult(id, "new"))).toBe(false);
  expect(gate.blocksInput()).toBe(true);
  gate.captureTurnEnd("new").finish();
  expect(gate.blocksInput()).toBe(false);
  gate.observe({ ...nativeHook("SessionEnd"), hookEventName: "SessionEnd" });
  ask(id, "fresh");
  expect(gate.observe(failedResult(id))).toBe(true);
});

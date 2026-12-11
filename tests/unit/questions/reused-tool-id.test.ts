/** Replayed native results must identify the owner of a reused Claude tool ID (PRD §5.10). */
import { expect, test, vi } from "vitest";
import { ClaudeQuestionHookGate } from "../../../src/claude/questions/hook-decisions.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { fixture, registry } from "./helpers.ts";
import { nativeHook } from "./lifecycle-helpers.ts";

function setup() {
  const requests = registry();
  const gate = new ClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests));
  const ask = (id: string | undefined, promptId?: string) => {
    const hook = nativeHook("PreToolUse", { tool_use_id: id, prompt_id: promptId });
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
  gate.render(fixture("questions"));
  const [successor] = requests.list();
  expect(successor).toBeDefined();
  expect(gate.observe(failedResult("same"))).toBe(false);
  expect(gate.observe(nativeHook("PostToolUseFailure", { tool_use_id: "same" }))).toBe(false);
  expect(gate.observe(failedResult("same", "old"))).toBe(false);
  expect(requests.list()).toEqual([successor]);
  expect(gate.blocksInput()).toBe(true);
  expect(gate.observe(failedResult("same", "new"))).toBe(true);
  expect(requests.list()).toEqual([]);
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
  gate.render(fixture("questions"));
  expect(requests.list()).toHaveLength(1);
  expect(requests.keyFor(requests.list()[0]!.id)).toBe("keep");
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
});

test("a replayed ID-less hook with identical definitions cannot close the successor", () => {
  const { gate, ask } = setup();
  ask("same", "turn");
  expect(gate.observe(failedResult("same", "turn"))).toBe(true);
  ask("same", "turn");
  expect(
    gate.observe(nativeHook("PostToolUse", { tool_use_id: undefined, prompt_id: "turn" })),
  ).toBe(false);
});

test("an oversized retired identifier leaves unrelated native acknowledgements usable", () => {
  const { gate, ask } = setup();
  ask("old", "p".repeat(1025));
  expect(gate.observe(failedResult("old"))).toBe(true);
  ask("fresh", "new");
  expect(gate.observe(nativeHook("PostToolUse", { tool_use_id: "fresh", prompt_id: "new" }))).toBe(
    true,
  );
});

test("only a matching failed block from the question transcript can prove dismissal", () => {
  const { gate, requests } = setup();
  const pre = nativeHook("PreToolUse", { tool_use_id: "Q", prompt_id: undefined });
  const mirror = nativeHook("PermissionRequest", {
    tool_use_id: "mirror",
    prompt_id: "turn",
    transcript_path: "/session",
  });
  for (const hook of [pre, mirror]) {
    gate.observe(hook);
    gate.resolveHookResult(hook.raw, undefined);
  }
  gate.render(fixture("questions"));
  const [original] = requests.list();
  expect(original).toBeDefined();
  const event = { ...failedResult("Q", "turn"), transcriptPath: "/session" };
  expect(gate.observe({ ...event, transcriptPath: "/other" })).toBe(false);
  expect(gate.observe({ ...event, turnId: "stale" })).toBe(false);
  expect(gate.observe({ ...event, raw: {} })).toBe(false);
  expect(
    gate.observe({
      ...event,
      raw: {
        message: {
          content: [
            { type: "text", text: "[Request interrupted by user]" },
            { type: "tool_result", tool_use_id: "another", is_error: true },
            { type: "tool_result", tool_use_id: "Q", is_error: false },
          ],
        },
      },
    }),
  ).toBe(false);
  expect(requests.list()).toEqual([original]);
  expect(gate.observe(event)).toBe(true);
  expect(gate.observe(event)).toBe(false);
});

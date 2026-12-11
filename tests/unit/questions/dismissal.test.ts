/** Repaint fallback and retained call identities for Claude dismissal (C-QUESTION-03). */
import { expect, test } from "vitest";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { fixture, registry } from "./helpers.ts";
import { composer, nativeHook } from "./lifecycle-helpers.ts";

test.each([
  { tool_use_id: undefined, transcript_path: "/transcript" },
  { tool_use_id: "native", transcript_path: undefined },
])("permission without a usable transcript result keeps composer fallback", (fields) => {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  adapter.observe(nativeHook("PermissionRequest", fields));
  adapter.render(fixture("questions"));
  expect(requests.list()).toHaveLength(1);
  adapter.render(composer());
  expect(requests.list()).toEqual([]);
});

test("repeated fallback closure under the same identity cannot restore transcript authority", () => {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  for (let call = 0; call < 2; call++) {
    adapter.observe(nativeHook());
    adapter.render(fixture("questions"));
    expect(requests.list()).toHaveLength(1);
    adapter.render(composer());
    expect(requests.list()).toEqual([]);
  }
  adapter.observe(nativeHook());
  expect(
    adapter.observe({
      ...nativeHook(),
      source: "transcript",
      kind: "tool_result",
      toolUseId: "native",
      raw: {
        message: { content: [{ type: "tool_result", tool_use_id: "native", is_error: true }] },
      },
    }),
  ).toBe(false);
});

test("the 1,024th retired call retains exact 1,024-code-unit tool and prompt IDs", () => {
  const adapter = new ClaudeQuestionAdapter(registry());
  const ask = (tool_use_id: string, prompt_id: string) =>
    adapter.observe(nativeHook("PreToolUse", { tool_use_id, prompt_id }));
  const complete = (tool_use_id: string, prompt_id: string) =>
    adapter.observe(nativeHook("PostToolUse", { tool_use_id, prompt_id }));
  for (let n = 0; n < 1023; n++) {
    ask(String(n), "old");
    expect(complete(String(n), "old")).toBe(true);
  }
  const id = "🟡".repeat(512);
  const old = "🟢".repeat(512);
  ask(id, old);
  expect(complete(id, old)).toBe(true);
  ask(id, "next");
  expect(complete(id, old)).toBe(false);
  expect(complete(id, "next")).toBe(true);
});

test("C-QUESTION-03 a failed transcript result must match the full oversized prompt on a reused tool ID", () => {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  adapter.observe(nativeHook("PreToolUse", { prompt_id: "old" }));
  adapter.observe(nativeHook("PostToolUse", { prompt_id: "old" }));
  const prefix = "x".repeat(1024);
  const own = `${prefix}A`;
  adapter.observe(nativeHook("PreToolUse", { prompt_id: own }));
  adapter.render(fixture("questions"));
  const original = requests.list();
  expect(original).toHaveLength(1);
  const result = {
    ...nativeHook(),
    source: "transcript",
    kind: "tool_result",
    toolUseId: "native",
    raw: { message: { content: [{ type: "tool_result", tool_use_id: "native", is_error: true }] } },
  } as const;
  expect(adapter.observe({ ...result, turnId: `${prefix}B` })).toBe(false);
  expect(adapter.observe({ ...result, turnId: "old" })).toBe(false);
  expect(requests.list()).toEqual(original);
  expect(adapter.observe({ ...result, turnId: own })).toBe(true);
  expect(requests.list()).toEqual([]);
});

test("an ID-less completion supplies the same oversized prompt before it can claim the question", () => {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  const own = "p".repeat(1025);
  adapter.observe(nativeHook("PreToolUse", { tool_use_id: undefined, prompt_id: own }));
  adapter.render(fixture("questions"));
  const original = requests.list();
  expect(original).toHaveLength(1);
  const complete = (promptId?: string) =>
    adapter.observe(nativeHook("PostToolUse", { tool_use_id: undefined, prompt_id: promptId }));
  expect(complete()).toBe(false);
  expect(complete(`${own}x`)).toBe(false);
  expect(requests.list()).toEqual(original);
  expect(complete(own)).toBe(true);
  expect(requests.list()).toEqual([]);
});

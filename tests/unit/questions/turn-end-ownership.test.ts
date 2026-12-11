/** Turn boundaries use native prompt and physical submission ownership (C-QUESTION-03). */
import { expect, test } from "vitest";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { fixture, registry } from "./helpers.ts";
import { nativeHook } from "./lifecycle-helpers.ts";
import { questionTurnHarness as setup } from "./turn-end-helpers.ts";

test("C-QUESTION-03 an identified or anonymous ending cannot distinguish two physical submissions sharing a prompt ID", () => {
  const h = setup();
  h.submit("reused");
  h.ask("older");
  h.submit("reused");
  h.ask("active");
  const both = h.requests.list();
  expect(both).toHaveLength(2);
  h.gate.captureTurnEnd("reused").finish();
  h.gate.captureTurnEnd(undefined).finish();
  expect(h.requests.list()).toEqual(both);
});

test("C-QUESTION-03 an anonymous failure can retire parallel questions on one authenticated turn", () => {
  const h = setup();
  h.submit("turn");
  h.ask("first");
  h.ask("second");
  expect(h.requests.list()).toHaveLength(2);
  h.gate.captureTurnEnd(undefined).finish();
  expect(h.requests.list()).toEqual([]);
});

test("C-QUESTION-03 an anonymous ending cannot distinguish multiple anonymous question owners", () => {
  const h = setup();
  h.ask("first");
  h.ask("other");
  const both = h.requests.list();
  expect(both).toHaveLength(2);
  h.gate.captureTurnEnd(undefined).finish();
  expect(h.requests.list()).toEqual(both);
});

test("C-QUESTION-03 an anonymous ending retains the new physical generation after a prompt ID is reused", () => {
  const h = setup();
  h.submit("reused");
  h.ask("earlier");
  h.gate.observe(nativeHook("PostToolUseFailure", { prompt_id: "reused", tool_use_id: "earlier" }));
  expect(h.requests.list()).toEqual([]);
  h.submit("reused");
  h.ask("later");
  const [later] = h.requests.list();
  expect(later).toBeDefined();
  h.gate.captureTurnEnd(undefined).finish();
  expect(h.requests.list()).toEqual([later]);
});

test("C-QUESTION-03 an identified ending closes only questions from its prompt", () => {
  const h = setup();
  h.ask("first", "one");
  h.ask("second", "two");
  const [first, second] = h.requests.list();
  const closed: string[] = [];
  h.requests.onEvent((event) => {
    if (event.phase === "closed" && event.request === first) closed.push(event.reason);
  });
  h.gate.captureTurnEnd("one").finish();
  expect(h.requests.list()).toEqual([second]);
  expect(closed).toEqual(["unavailable"]);
});

test("C-QUESTION-03 an identified ending remains ambiguous after its earlier question retires", () => {
  const h = setup();
  h.submit("reused");
  h.ask("old");
  h.gate.captureTurnEnd("reused").finish();
  expect(h.requests.list()).toEqual([]);
  h.submit("reused");
  h.ask("successor");
  const [successor] = h.requests.list();
  expect(successor).toBeDefined();
  h.gate.captureTurnEnd("reused").finish();
  expect(h.requests.list()).toEqual([successor]);
});

test("C-QUESTION-03 a reused prompt ID can belong to an earlier questionless turn", () => {
  const h = setup();
  h.submit("reused");
  h.turns.notePromptSubmit("reused");
  h.submit("other");
  h.turns.notePromptSubmit("other");
  h.submit("reused");
  h.ask("successor");
  const [successor] = h.requests.list();
  expect(successor).toBeDefined();
  h.gate.captureTurnEnd("reused").finish();
  expect(h.requests.list()).toEqual([successor]);
});

test("C-QUESTION-03 exceeding prompt history bounds keeps unknown endings ambiguous and known owners usable", () => {
  const h = setup();
  const oversized = "x".repeat(1025);
  h.ask("oversized", oversized);
  h.gate.captureTurnEnd(oversized).finish();
  expect(h.requests.list()).toHaveLength(1);
  for (let id = 0; id < 1024; id++) h.turns.notePromptSubmit(String(id));
  h.ask("overflow", "overflow");
  h.gate.captureTurnEnd("overflow").finish();
  const held = h.requests.list();
  expect(held).toHaveLength(2);
  h.ask("known", "1023");
  expect(h.requests.list()).toHaveLength(3);
  h.gate.captureTurnEnd("1023").finish();
  expect(h.requests.list()).toEqual(held);
});

test("C-QUESTION-03 verified guidance after prompt ID reuse cannot restore a unique owner", () => {
  const h = setup();
  h.turns.notePromptSubmit("reused");
  h.turns.notePromptSubmit("reused");
  h.turns.notePromptSubmit("reused", "same_turn_guidance");
  h.ask("question", "reused");
  const held = h.requests.list();
  expect(held).toHaveLength(1);
  h.gate.captureTurnEnd("reused").finish();
  expect(h.requests.list()).toEqual(held);
});

test("C-QUESTION-03 a captured ending cannot close a replacement registered during its callbacks", () => {
  const h = setup();
  h.ask("original", "turn");
  const ending = h.gate.captureTurnEnd("turn");
  expect(ending.isCurrent()).toBe(true);
  h.gate.observe(nativeHook("PostToolUseFailure", { tool_use_id: "original" }));
  h.ask("original", "turn");
  const [replacement] = h.requests.list();
  expect(replacement).toBeDefined();
  expect(ending.isCurrent()).toBe(false);
  ending.finish();
  expect(h.requests.list()).toEqual([replacement]);
});

test("C-QUESTION-03 an oversized hook ID is discarded and only native completion can retire its question", () => {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  const oversized = "x".repeat(1_025);
  const hook = nativeHook("PreToolUse", { prompt_id: oversized });
  adapter.observe(hook, (candidate) => {
    expect(candidate.promptId).toBeNull();
  });
  adapter.render(fixture("questions"));
  const held = requests.list();
  expect(held).toHaveLength(1);
  adapter.captureTurnEnd(oversized).finish();
  adapter.captureTurnEnd(undefined).finish();
  expect(requests.list()).toEqual(held);
  adapter.observe(nativeHook("PostToolUse", { prompt_id: oversized }));
  expect(requests.list()).toEqual([]);
});

test.each([
  [undefined, "x".repeat(1_025)],
  ["x".repeat(1_025), undefined],
  ["x".repeat(1_025), "y".repeat(1_025)],
])("C-QUESTION-03 an over-limit ID cannot associate a permission mirror by its question text", (first, second) => {
  const adapter = new ClaudeQuestionAdapter(registry());
  adapter.observe(nativeHook("PreToolUse", { tool_use_id: "first", prompt_id: first }));
  const owners: string[] = [];
  adapter.observe(
    nativeHook("PermissionRequest", { tool_use_id: "second", prompt_id: second }),
    (candidate) => owners.push(candidate.nativeKey),
  );
  expect(owners).toEqual(["second"]);
});

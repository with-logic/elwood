/** Turn boundaries use native prompt and physical submission ownership (C-QUESTION-03). */
import { expect, test } from "vitest";
import { ClaudeQuestionHookGate } from "../../../src/claude/questions/hook-decisions.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { registry } from "./helpers.ts";
import { nativeHook } from "./lifecycle-helpers.ts";

function setup() {
  const requests = registry();
  let submission = 0;
  let activePromptId: string | undefined;
  const adapter = new ClaudeQuestionAdapter(requests, {
    activePromptId: () => activePromptId,
    captureSubmission: () => {
      const captured = submission;
      return () => submission === captured;
    },
  });
  const gate = new ClaudeQuestionHookGate(adapter);
  const ask = (toolUseId: string, promptId?: string) => {
    const hook = nativeHook("PermissionRequest", { tool_use_id: toolUseId, prompt_id: promptId });
    gate.observe(hook);
    gate.resolveHookResult(hook.raw, undefined);
  };
  const submit = (promptId: string) => {
    submission++;
    activePromptId = promptId;
  };
  return { requests, gate, ask, submit, turns: adapter.turns };
}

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
  h.gate.captureTurnEnd(undefined, "dismissed").finish();
  expect(h.requests.list()).toEqual(both);
});

test("C-QUESTION-03 an anonymous failure can retire parallel questions on one authenticated turn", () => {
  const h = setup();
  h.submit("turn");
  h.ask("first");
  h.ask("second");
  expect(h.requests.list()).toHaveLength(2);
  h.gate.captureTurnEnd(undefined, "failed").finish();
  expect(h.requests.list()).toEqual([]);
});

test("C-QUESTION-03 an anonymous interruption cannot distinguish multiple anonymous question owners", () => {
  const h = setup();
  h.ask("first");
  h.ask("other");
  const both = h.requests.list();
  expect(both).toHaveLength(2);
  h.gate.captureTurnEnd(undefined, "dismissed").finish();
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
  h.gate.captureTurnEnd(undefined, "dismissed").finish();
  expect(h.requests.list()).toEqual([later]);
});

test("C-QUESTION-03 an identified native interruption cancels only questions from its prompt", () => {
  const h = setup();
  h.ask("first", "one");
  h.ask("second", "two");
  const [first, second] = h.requests.list();
  const closed: string[] = [];
  h.requests.onEvent((event) => {
    if (event.phase === "closed" && event.request === first) closed.push(event.reason);
  });
  h.gate.captureTurnEnd("one", "dismissed").finish();
  expect(h.requests.list()).toEqual([second]);
  expect(closed).toEqual(["cancelled"]);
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
  h.gate.captureTurnEnd("reused", "failed").finish();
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
  h.ask("known", "0");
  expect(h.requests.list()).toHaveLength(3);
  h.gate.captureTurnEnd("0").finish();
  expect(h.requests.list()).toEqual(held);
});

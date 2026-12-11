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
  return { requests, gate, ask, submit };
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

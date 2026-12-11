/** Idle recovery respects exact native owners and deferred Stop closures (PRD §5.10). */
import { expect, test } from "vitest";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { fixture, frame, registry } from "./helpers.ts";
import { nativeHook, nativeQuestions } from "./lifecycle-helpers.ts";

function setup() {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  function ask(id: string, prefix: string) {
    adapter.observe(
      nativeHook("PreToolUse", {
        tool_use_id: id,
        tool_input: {
          questions: nativeQuestions.map((question) => ({
            ...question,
            question: prefix + question.question,
          })),
        },
      }),
    );
    adapter.render(
      frame(
        fixture("questions").text.replaceAll("Which test color?", `${prefix}Which test color?`),
      ),
    );
  }
  return { adapter, ask, requests };
}

test("idle expiry leaves the question awaiting deferred Stop closure", () => {
  const { adapter, ask, requests } = setup();
  ask("first", "First ");
  const [first] = requests.list();
  expect(first).toBeDefined();
  const ending = adapter.captureTurnEnd(undefined);
  ending.startClosing();
  expect(adapter.hasCandidates).toBe(false);
  expect(adapter.blocksInput()).toBe(true);
  ask("second", "Second ");
  const [, second] = requests.list();
  expect(second).toBeDefined();
  expect(adapter.hasCandidates).toBe(true);
  const closed: unknown[] = [];
  requests.onClose((id, reason, byElwood) => closed.push([id, reason, byElwood]));
  adapter.expireIdleQuestions(() => true);
  expect(requests.list()).toEqual([first]);
  expect(closed).toEqual([[second?.id, "unavailable", true]]);
  expect(adapter.hasCandidates).toBe(false);
  ending.finish();
  expect(requests.list()).toEqual([]);
  expect(closed).toEqual([
    [second?.id, "unavailable", true],
    [first?.id, "unavailable", false],
  ]);
});

test("an expiry snapshot cannot close a replacement installed by a close observer", () => {
  const { adapter, ask, requests } = setup();
  ask("first", "First ");
  ask("second", "Second ");
  const [first] = requests.list();
  expect(first).toBeDefined();
  requests.onClose((id) => {
    if (id === first?.id) ask("second", "Successor ");
  });
  adapter.expireIdleQuestions(() => true);
  expect(requests.list().map((request) => request.questions[0]?.prompt)).toEqual([
    "Successor Which test color?",
  ]);
});

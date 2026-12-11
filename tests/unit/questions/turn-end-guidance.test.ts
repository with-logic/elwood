/** Authenticated Claude submission evidence resolves question ownership (C-QUESTION-03). */
import { expect, test } from "vitest";
import { QuestionTurnHistory } from "../../../src/claude/questions/turn-end.ts";
import { questionTurnHarness } from "./turn-end-helpers.ts";

test("C-QUESTION-03 a question without a prompt ID belongs to the authenticated raw submission", () => {
  const h = questionTurnHarness();
  h.turns.notePromptSubmit("from-raw-input");
  h.ask("raw-question");
  const [request] = h.requests.list();
  expect(request).toBeDefined();
  h.gate.captureTurnEnd("unrelated").finish();
  expect(h.requests.list()).toEqual([request]);
  const end = h.gate.captureTurnEnd("from-raw-input");
  expect(end.isCurrent()).toBe(true);
  end.finish();
  expect(h.requests.list()).toEqual([]);
});

test("C-QUESTION-03 verified guidance identifies a question observed between Enter and UserPromptSubmit", () => {
  const h = questionTurnHarness();
  h.turns.notePromptSubmit("running");
  h.submit("running");
  h.ask("pre-submit-question");
  h.ask("pre-submit-question");
  const [request] = h.requests.list();
  expect(request).toBeDefined();
  expect(h.gate.captureTurnEnd("running").isCurrent()).toBe(false);
  h.turns.notePromptSubmit("running", "same_turn_guidance");
  const end = h.gate.captureTurnEnd("running");
  expect(end.isCurrent()).toBe(true);
  end.finish();
  expect(h.requests.list()).toEqual([]);
});

test("C-QUESTION-03 guidance after a questionless main reused the prompt cannot erase the reuse", () => {
  const h = questionTurnHarness();
  h.turns.notePromptSubmit("reused");
  h.turns.notePromptSubmit("reused");
  h.submit("reused");
  h.ask("pre-guidance-question");
  h.turns.notePromptSubmit("reused", "same_turn_guidance");
  const requests = h.requests.list();
  expect(requests).toHaveLength(1);
  h.gate.captureTurnEnd("reused").finish();
  expect(h.requests.list()).toEqual(requests);
});

test("C-QUESTION-03 later guidance cannot settle a different generation's unidentified submission", () => {
  const h = questionTurnHarness();
  h.turns.notePromptSubmit("same");
  h.submit("same");
  h.ask("uncertain-question");
  h.submit("same");
  h.turns.notePromptSubmit("same", "same_turn_guidance");
  h.ask("after-guidance");
  const requests = h.requests.list();
  expect(requests).toHaveLength(2);
  h.gate.captureTurnEnd("same").finish();
  expect(h.requests.list()).toEqual(requests);
});

test("C-QUESTION-03 a completed raw prompt cannot lend its ID to a later question", () => {
  const h = questionTurnHarness();
  h.turns.notePromptSubmit("completed");
  h.gate.captureTurnEnd("unrelated").finish();
  expect(h.turns.activePromptId()).toBe("completed");
  h.gate.captureTurnEnd("completed").finish();
  h.ask("later-question");
  const requests = h.requests.list();
  expect(requests).toHaveLength(1);
  h.gate.captureTurnEnd("completed").finish();
  expect(h.requests.list()).toEqual(requests);
});

test("C-QUESTION-03 an earlier callback cannot forget a successor's authenticated raw prompt", () => {
  const h = questionTurnHarness();
  h.turns.notePromptSubmit("first");
  const firstEnd = h.gate.captureTurnEnd(undefined);
  h.turns.notePromptSubmit("second");
  firstEnd.finish();
  expect(h.turns.activePromptId()).toBe("second");
});

test("C-QUESTION-03 a 1,024-code-unit prompt ID identifies and retires its question", () => {
  const h = questionTurnHarness();
  const promptId = "🚀".repeat(512);
  h.turns.notePromptSubmit(promptId);
  h.ask("maximum-length-owner");
  expect(h.requests.list()).toHaveLength(1);
  h.gate.captureTurnEnd(promptId).finish();
  expect(h.requests.list()).toEqual([]);
});

test("C-QUESTION-03 only bounded authenticated IDs can identify later ID-less questions", () => {
  const h = questionTurnHarness();
  h.turns.notePromptSubmit("x".repeat(1025));
  expect(h.turns.activePromptId()).toBeUndefined();
  const isolated = new QuestionTurnHistory();
  isolated.notePromptSubmit("unverified");
  expect(isolated.activePromptId()).toBeUndefined();
});

test("C-QUESTION-03 authenticated guidance before a question retains the running owner", () => {
  const h = questionTurnHarness();
  h.turns.notePromptSubmit("running");
  h.submit("running");
  h.turns.notePromptSubmit("running", "same_turn_guidance");
  h.ask("later-question");
  expect(h.requests.list()).toHaveLength(1);
  h.gate.captureTurnEnd("running").finish();
  expect(h.requests.list()).toEqual([]);
});

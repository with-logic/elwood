/** Bound the live Claude hook ownership retained for PRD §5.10. */
import { expect, test } from "vitest";
import { createCandidate } from "../../../src/claude/questions/candidate.ts";
import {
  QuestionHookBudget,
  questionHookByteLimit,
  questionHookBytes,
  questionHookEntryLimit,
} from "../../../src/claude/questions/hook-budget.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { registry } from "./helpers.ts";

test("aggregate reservations accept the exact byte limit and release capacity after settlement", () => {
  const budget = new QuestionHookBudget();
  expect(budget.reserve(questionHookByteLimit - 1)).toBe(true);
  expect(budget.reserve(2)).toBe(false);
  expect(budget.reserve(1)).toBe(true);
  budget.release(questionHookByteLimit - 1);
  expect(budget.reserve(questionHookByteLimit - 1)).toBe(true);
  budget.clear();
  expect(budget.reserve(questionHookByteLimit)).toBe(true);
});

test("count limits also bound bindings with no retained question text", () => {
  const budget = new QuestionHookBudget();
  for (let i = 0; i < questionHookEntryLimit; i++) expect(budget.reserve(0)).toBe(true);
  expect(budget.reserve(0)).toBe(false);
  budget.release(0);
  expect(budget.reserve(0)).toBe(true);
  budget.clear();
  expect(budget.reserve(1)).toBe(true);
});

test("the estimate covers structures, question and option text, native IDs and transcript paths", () => {
  const empty = { question: "", header: "", options: [] };
  const emptyBytes = questionHookBytes([empty]);
  const optionBytes = questionHookBytes([{ ...empty, options: [{ label: "" }] }]);
  expect(emptyBytes).toBeGreaterThan(questionHookBytes([]));
  expect(optionBytes).toBeGreaterThan(emptyBytes);
  const full = [{ question: "q", header: "h", options: [{ label: "l", description: "d" }] }];
  expect(questionHookBytes(full, "id", "turn", "/path")).toBe(
    optionBytes + 2 * "qhldidturn/path".length,
  );
});

test("a single large ID, many empty options or an oversized description exhaust the byte pool", () => {
  const huge = "x".repeat(questionHookByteLimit);
  const question = { question: "q", header: "h", options: [] };
  const budget = new QuestionHookBudget();
  expect(budget.reserve(questionHookBytes([], huge))).toBe(false);
  expect(budget.reserve(questionHookBytes([], undefined, huge))).toBe(false);
  const emptyOptions = Array.from({ length: 32_768 }, () => ({ label: "" }));
  expect(budget.reserve(questionHookBytes([{ ...question, options: emptyOptions }]))).toBe(false);
  const options = [{ label: "", description: huge }];
  expect(budget.reserve(questionHookBytes([{ ...question, options }]))).toBe(false);
});

test("copying option metadata retains only the fields covered by the live budget", () => {
  const options = [{ label: "Blue", unrelated: "provider-specific metadata" }];
  const candidate = createCandidate(
    "id",
    [{ question: "Color?", header: "Color", options }],
    undefined,
  );
  expect(candidate.questions[0]?.options).toEqual([{ label: "Blue" }]);
});

test("a reentrant diagnostic cannot report the same overflow twice", () => {
  let reported = 0;
  const adapter = new ClaudeQuestionAdapter(registry(), undefined, () => {
    reported++;
    adapter.hooks.overflow();
  });
  adapter.hooks.overflow();
  expect(reported).toBe(1);
});

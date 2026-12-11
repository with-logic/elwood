/** Only the generation that answered a question can release its hold (PRD §5.10). */
import { expect, test, vi } from "vitest";
import { createCandidate } from "../../../src/claude/questions/candidate.ts";
import { DirectAnswerTurn } from "../../../src/claude/questions/direct-answer-turn.ts";
import { nativeQuestions } from "./lifecycle-helpers.ts";

const answer = { behavior: "allow", updatedInput: { answers: { question: "answer" } } } as const;

function call(current: () => boolean) {
  return createCandidate("ask", nativeQuestions, undefined, {
    promptId: "turn",
    isSubmissionGenerationCurrent: current,
    oversizedPromptDigest: undefined,
  });
}

test("subagent answers and late decisions on a superseded turn cannot hold main input", () => {
  const turn = new DirectAnswerTurn();
  let current = true;
  const candidate = call(() => current);
  expect(turn.callerOwnsQuestion(candidate, answer, false)).toBe(true);
  expect(turn.holdsInput).toBe(false);
  current = false;
  expect(turn.callerOwnsQuestion(candidate, answer, true)).toBe(true);
  expect(turn.holdsInput).toBe(false);
});

test("an ending in flight can release a later answer only for a captured call", () => {
  const turn = new DirectAnswerTurn();
  let current = true;
  const candidate = call(() => current);
  const matching = turn.captureEnd({
    owns: (item) => item === candidate,
    ownsHookOwner: () => true,
  });
  const other = turn.captureEnd({ owns: () => false, ownsHookOwner: () => true });
  turn.callerOwnsQuestion(candidate, answer, true);
  expect(other()).toBeUndefined();
  expect(turn.holdsInput).toBe(true);
  const collected = vi.spyOn(WeakRef.prototype, "deref").mockReturnValueOnce(undefined);
  try {
    expect(matching()).toBeUndefined();
  } finally {
    collected.mockRestore();
  }
  const releasedOwnerIsCurrent = matching();
  expect(releasedOwnerIsCurrent?.()).toBe(true);
  current = false;
  expect(releasedOwnerIsCurrent?.()).toBe(false);
  expect(turn.holdsInput).toBe(false);
});

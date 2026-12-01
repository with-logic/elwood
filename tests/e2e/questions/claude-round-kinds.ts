/** Each kind of native question round a Claude proof session can run (PRD §12, C-E2E-18). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Native proof rounds own these assertions.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { claudeDialogInputGraceMs } from "../../../src/claude/dialog-input-grace.ts";
import { arrowDown } from "../../../src/core/input/constants.ts";
import type { QuestionDialogState } from "../../../src/core/questions/errors.ts";
import type { ElwoodQuestionRequest } from "../../../src/index.ts";
import { waitFor } from "../wait-for.ts";
import {
  checkboxFinal,
  checkboxPrompt,
  type claudeProofTexts,
  groupedFinal,
  groupedPrompt,
  longTextFinal,
  longTextPrompt,
  textFinal,
  textPrompt,
} from "./claude-cases.ts";
import type { ClaudeElwoodAnswer, claudeQuestionRounds } from "./claude-round.ts";

export type ClaudeRoundKind =
  | "grouped"
  | "text"
  | "long-text"
  | "checkbox"
  | "prechecked-checkbox"
  | "stopped";

/** A person at the native terminal: keys that bypass Elwood, the screen they see, and a hook on
 * Elwood's writes. */
export type ClaudeProofPerson = {
  readonly press: (input: string) => void;
  readonly screen: () => string | undefined;
  readonly beforeWrite: (listener: ((data: string) => void) | undefined) => void;
};
const personKeyGapMs = 300;
const personCheckTimeoutMs = 10_000;
/** How far inside Claude's input grace the deadline-only attempt must start. */
const graceMarginMs = 500;

const untilScreen = (person: ClaudeProofPerson, drawn: RegExp, missing: string) =>
  waitFor(
    () => (drawn.test(person.screen() ?? "") ? true : undefined),
    missing,
    personCheckTimeoutMs,
  );

/** A person checks Cherry at the native terminal, then Elwood answers. */
async function checkCherryThenAnswer(person: ClaudeProofPerson, elwood: ClaudeElwoodAnswer) {
  // Claude ignores keys pressed before its dialog input grace ends.
  await delay(claudeDialogInputGraceMs);
  for (const key of [arrowDown, arrowDown, " "]) {
    person.press(key);
    await delay(personKeyGapMs);
  }
  await untilScreen(person, /\[✔\] Cherry/, "Cherry must be checked after the person's keys");
  await elwood();
  return "answered" as const;
}

/** Elwood's attempts stop before and at its first key; the person then answers. */
async function stopElwood(
  person: ClaudeProofPerson,
  elwood: ClaudeElwoodAnswer,
  raisedAtMs: number,
) {
  const stopped = (state: QuestionDialogState) => ({
    code: "question_answer_failed",
    details: { category: "aborted", state },
  });
  // A 1 ms deadline ends before any key only while Claude's input grace holds Elwood's first key.
  const sinceRaisedMs = performance.now() - raisedAtMs;
  assert.ok(sinceRaisedMs < claudeDialogInputGraceMs - graceMarginMs, "Input grace already ended");
  // A deadline that ends before any key leaves the request answerable for the next attempt.
  await assert.rejects(elwood({ timeoutMs: 1 }), stopped("untouched"));
  const caller = new AbortController();
  person.beforeWrite((data) => {
    if (data === arrowDown) caller.abort();
  });
  try {
    await assert.rejects(elwood({ signal: caller.signal }), stopped("staged"));
  } finally {
    person.beforeWrite(undefined);
  }
  // Elwood's Down reached Claude, so the person submits the highlighted option.
  await untilScreen(person, /❯ 2\. Detailed/, "Elwood's first key must move to Detailed");
  person.press("\r");
  return "unavailable" as const;
}

/** The native option IDs for these labels, in the given order. */
function optionIds(
  question: ElwoodQuestionRequest["questions"][number],
  labels: readonly string[],
): readonly string[] {
  return labels.map((label) => {
    const option = question.options.find((item) => item.label === label);
    if (!option) throw new Error(`Native option ${label} must be present`);
    return option.id;
  });
}

/**
 * `claudeQuestionRounds` runs any one round; this gives each kind its prompt, its answer and the
 * native answers it expects. Each runner returns the request ID and how its request closed.
 */
export function claudeRoundsByKind(
  round: ReturnType<typeof claudeQuestionRounds>,
  texts: ReturnType<typeof claudeProofTexts>,
  person: ClaudeProofPerson,
): Readonly<Record<ClaudeRoundKind, () => ReturnType<ReturnType<typeof claudeQuestionRounds>>>> {
  const fruits = (request: ElwoodQuestionRequest) =>
    request.questions.map((question) => ({
      questionId: question.id,
      optionIds: optionIds(question, ["Apple", "Cherry"]),
    }));
  // Claude lists checked labels in check order; Elwood's completion must still be native order.
  const fruitAnswers = { "Which test fruits?": "Apple, Cherry" };
  return {
    grouped: () =>
      round(
        groupedPrompt,
        (request) =>
          request.questions.map((question) => ({
            questionId: question.id,
            optionIds: optionIds(
              question,
              question.header === "Color" ? ["Blue"] : ["Logging", "Metrics"],
            ),
          })),
        { "Which test color?": "Blue", "Which test features?": "Logging, Metrics" },
        groupedFinal,
      ),
    text: () =>
      round(
        textPrompt,
        (request) =>
          request.questions.map((question) => ({ questionId: question.id, text: texts.note })),
        { "Which test note?": texts.note },
        textFinal,
      ),
    "long-text": () =>
      round(
        longTextPrompt,
        (request) =>
          request.questions.map((question) => ({
            questionId: question.id,
            text: question.header === "Link" ? texts.link : texts.summary,
          })),
        // Elwood pastes LF line endings; Claude reports the exact pasted text, not its wrapped rows.
        {
          "Which test summary?": texts.summary.replace("\r\n", "\n"),
          "Which test link?": texts.link,
        },
        longTextFinal,
      ),
    checkbox: () => round(checkboxPrompt, fruits, fruitAnswers, checkboxFinal),
    "prechecked-checkbox": () =>
      round(checkboxPrompt, fruits, fruitAnswers, checkboxFinal, (elwood) =>
        checkCherryThenAnswer(person, elwood),
      ),
    stopped: () =>
      round(
        textPrompt,
        (request) =>
          request.questions.map((question) => ({
            questionId: question.id,
            optionIds: optionIds(question, ["Detailed"]),
          })),
        { "Which test note?": "Detailed" },
        textFinal,
        (elwood, raisedAtMs) => stopElwood(person, elwood, raisedAtMs),
      ),
  };
}

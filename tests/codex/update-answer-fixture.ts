/**
 * Helpers for answering a listed Codex update offer on fake timers (PRD §5.13 "Codex update
 * answers", C-ATTN-13).
 */

import type { AnswerFailureCategory } from "../../src/core/dialogs/answer-failure.ts";
import type { CodexSessionApi, ElwoodDialogRequest } from "../../src/index.ts";
import { firstListed, openOnFakeTimers, required } from "./update-dialog-fixture.ts";

export const down = "\u001b[B";

/** The answer's outcome, retaining the public code and failure category. */
export const outcome = (answer: Promise<void>) =>
  answer.then(
    () => "answered" as const,
    (error: { code: string; details: { category?: string } }) => ({
      code: error.code,
      category: error.details.category,
    }),
  );

export const answerFailed = (category: AnswerFailureCategory) => ({
  code: "dialog_answer_failed",
  category,
});

export const choice = (request: ElwoodDialogRequest, label: string) =>
  required(
    request.choices.find((row) => row.label === label || row.label.startsWith(`${label} (`)),
    `the ${label} choice`,
  );

/** A session on fake timers whose offer raw caller input took over, so it is listed. */
export async function listedOnFakeTimers() {
  const opened = await openOnFakeTimers();
  await opened.paintOffer();
  await opened.session.sendKeys(down);
  const request = await firstListed(opened.session);
  const answer = (label: string, options?: Parameters<CodexSessionApi["answerDialog"]>[2]) =>
    outcome(opened.session.answerDialog(request.id, choice(request, label).id, options));
  return { ...opened, request, answer };
}

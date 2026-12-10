/**
 * A host's structured trust answer accepts trust only when its affirmative choice's confirming
 * write fulfills; a declining choice never does, and native exit cannot confirm an affirmative
 * answer (PRD §5.3, C-ATTN-07, C-API-76).
 */
import { expect, test } from "vitest";
import { failed, trustAnswers } from "../fixtures/workspace-trust-answers.ts";

test("C-API-76 an affirmative answer accepts trust once its confirming write fulfills", async () => {
  const { answers, write, accepted } = trustAnswers();
  let release = () => {};
  write.mockReturnValueOnce(new Promise((resolve) => (release = () => resolve(undefined))));
  const operation = answers.answer("request", "choice");
  expect(write).toHaveBeenCalledExactlyOnceWith("\r");
  // The write has not fulfilled: no key has reached the prompt yet.
  expect(accepted).not.toHaveBeenCalled();
  release();
  await write.mock.results[0]!.value;
  expect(accepted).toHaveBeenCalledOnce();
  expect(answers.recordConfirmation("affirmative")).toBe(true);
  await operation;
});

test.each([
  "back",
  "exit",
] as const)("C-API-76 a %s answer never accepts trust", async (outcome) => {
  const { answers, write, reconcile, accepted } = trustAnswers({ outcome });
  const operation = answers.answer("request", "choice");
  await write.mock.results[0]!.value;
  expect(reconcile).toHaveBeenCalledOnce();
  answers.revoke();
  await expect(operation).rejects.toMatchObject({ code: "dialog_answer_failed" });
  expect(accepted).not.toHaveBeenCalled();
});

test("C-API-76 a failed confirming write accepts nothing", async () => {
  const { answers, write, accepted } = trustAnswers();
  write.mockRejectedValueOnce(new Error("closed"));
  await expect(answers.answer("request", "choice")).rejects.toMatchObject(failed("terminal_write"));
  expect(accepted).not.toHaveBeenCalled();
});

test("C-ATTN-07 native exit cannot confirm an affirmative answer", async () => {
  const { answers, write, reconcile } = trustAnswers();
  const operation = answers.answer("request", "choice");
  expect(write).toHaveBeenCalledExactlyOnceWith("\r");
  await write.mock.results[0]!.value;
  expect(reconcile).toHaveBeenCalledOnce();
  answers.nativeExit(true);
  await expect(operation).rejects.toMatchObject(failed("terminal_exit"));
});

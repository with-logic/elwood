/**
 * The host's answer to a trust hold's prompt, and whether a frame has drawn the prompt since:
 * only an answered prompt that no frame draws any more stops holding input from the backstop
 * (PRD §5.4, C-API-76, C-TRUST-01).
 */
import { expect, test } from "vitest";
import { AnsweredPrompt } from "../../src/core/trust/answered.ts";

test("C-TRUST-01 a prompt the host answered is gone once a frame no longer draws it", () => {
  const answered = new AnsweredPrompt();
  answered.frame("trust");
  answered.answeredByHost();
  expect(answered.gone(undefined)).toBe(false);
  answered.frame(undefined);
  expect(answered.gone(undefined)).toBe(true);
});

test("C-TRUST-01 a prompt drawn again after its answer needs an answer of its own", () => {
  const answered = new AnsweredPrompt();
  answered.frame("trust");
  answered.answeredByHost();
  answered.frame(undefined);
  answered.frame("trust");
  answered.frame(undefined);
  expect(answered.gone(undefined)).toBe(false);
});

test("C-TRUST-01 another prompt drawn after an answer needs an answer of its own", () => {
  const answered = new AnsweredPrompt();
  answered.frame("trust");
  answered.answeredByHost();
  answered.frame("hooks");
  answered.frame(undefined);
  expect(answered.gone(undefined)).toBe(false);
});

test("C-TRUST-01 an answer while no frame draws the prompt leaves it gone", () => {
  const answered = new AnsweredPrompt();
  answered.frame("trust");
  answered.frame(undefined);
  expect(answered.gone(undefined)).toBe(false);
  answered.answeredByHost();
  expect(answered.gone(undefined)).toBe(true);
});

test("C-TRUST-01 a redraw of the prompt before it leaves keeps its answer", () => {
  const answered = new AnsweredPrompt();
  answered.frame("trust");
  answered.answeredByHost();
  answered.frame("trust");
  expect(answered.gone(undefined)).toBe(false);
  answered.frame(undefined);
  expect(answered.gone(undefined)).toBe(true);
});

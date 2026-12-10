/**
 * The host's answer to a trust hold's prompt, and whether a frame has drawn the prompt since:
 * only an answered prompt that no frame draws any more stops holding input from the backstop.
 * Input to another screen answers nothing, and Elwood's answer to a returned prompt counts once
 * its write fulfills (PRD §5.4, C-API-76, C-TRUST-01).
 */
import { expect, test, vi } from "vitest";
import { claudeTrustClearance } from "../../src/claude/screen-table.ts";
import { AnsweredPrompt } from "../../src/core/trust/answered.ts";
import { TrustPromptResponder } from "../../src/core/trust/responder.ts";
import { claudeTrust } from "../fixtures/trust-composer.ts";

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

test("C-TRUST-01 input while no frame draws the prompt answers nothing", () => {
  const answered = new AnsweredPrompt();
  answered.frame("trust");
  answered.frame(undefined);
  answered.answeredByHost();
  expect(answered.gone(undefined)).toBe(false);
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

test("C-API-76 C-TRUST-01 Elwood's answer to a returned prompt counts once its write fulfills", async () => {
  vi.useFakeTimers();
  const responder = new TrustPromptResponder("claude", claudeTrustClearance, true);
  const gate = `${claudeTrust}\n❯ Yes\n  No`;
  let frame = gate;
  const retry = Promise.withResolvers<void>();
  // Claude erases the question on the first answer and remounts it; the retry is slow to go.
  const write = vi.fn((): Promise<void> | undefined => {
    if (write.mock.calls.length > 1) return retry.promise;
    frame = "";
    return undefined;
  });
  responder.handle(frame, write, () => frame);
  responder.handle(frame, write, () => frame);
  expect(responder.answeredPromptGone).toBe(true);
  // Past the retry interval, so the returned question is answered again at once.
  await vi.advanceTimersByTimeAsync(5_000);
  frame = gate;
  responder.handle(frame, write, () => frame);
  await vi.advanceTimersByTimeAsync(20);
  expect(write).toHaveBeenCalledTimes(2);
  frame = "";
  responder.handle(frame, write, () => frame);
  expect(responder.answeredPromptGone).toBe(false);
  retry.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(responder.answeredPromptGone).toBe(true);
  responder.dispose();
  vi.useRealTimers();
});

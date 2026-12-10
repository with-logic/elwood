/**
 * The host's answer to a trust hold's prompt, and whether a frame has drawn the prompt since:
 * only an answered prompt that no frame draws any more stops holding input from the backstop.
 * Input to another screen answers nothing. Elwood's answer counts while its latest write to
 * the prompt confirmed and fulfilled, and a prompt drawn again after leaving needs a new answer
 * (PRD §5.4, C-API-76, C-TRUST-01).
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

const onYes = `${claudeTrust}\n❯ Yes\n  No`;
const onNo = `${claudeTrust}\n  Yes\n❯ No`;
const confirmYes = "\u001b[H\r";

/** A Claude responder whose writes the test answers; each `show` draws a frame, read live. */
function claudeResponder(write: (keys: string) => Promise<void> | undefined) {
  vi.useFakeTimers();
  const responder = new TrustPromptResponder("claude", claudeTrustClearance, true);
  const writes = vi.fn(write);
  let current = "";
  const show = (frame: string) => {
    current = frame;
    responder.handle(frame, writes, () => current);
  };
  const done = () => {
    responder.dispose();
    vi.useRealTimers();
  };
  return { responder, writes, show, done };
}

test("C-API-76 C-TRUST-01 a selection Elwood writes after its answer suspends it until it confirms again", async () => {
  const { responder, writes, show, done } = claudeResponder(() => undefined);
  show(onYes);
  expect(writes.mock.calls).toEqual([[confirmYes]]);
  // Claude refuses an Enter inside its input guard and puts the caret back on "No" in place.
  show(onNo);
  await vi.advanceTimersByTimeAsync(20);
  expect(writes.mock.calls).toEqual([[confirmYes], ["\u001b[H"]]);
  show("");
  expect(responder.answeredPromptGone).toBe(false);
  show(onYes);
  await vi.advanceTimersByTimeAsync(20);
  expect(writes.mock.calls.at(-1)).toEqual([confirmYes]);
  show("");
  expect(responder.answeredPromptGone).toBe(true);
  done();
});

test("C-API-76 C-TRUST-01 a prompt drawn again after Elwood's answer left needs a new answer", () => {
  const { responder, writes, show, done } = claudeResponder(() => undefined);
  show(onYes);
  show("");
  expect(responder.answeredPromptGone).toBe(true);
  // Back within the retry interval, so Elwood does not type the same answer again yet.
  show(onYes);
  show("");
  expect(writes).toHaveBeenCalledTimes(1);
  expect(responder.answeredPromptGone).toBe(false);
  done();
});

test("C-API-76 C-TRUST-01 Elwood's write that fulfills after its prompt returned answers nothing", async () => {
  const retry = Promise.withResolvers<void>();
  const { responder, writes, show, done } = claudeResponder(() =>
    writes.mock.calls.length > 1 ? retry.promise : undefined,
  );
  show(onYes);
  show("");
  // Past the retry interval, so the returned question is answered again at once.
  await vi.advanceTimersByTimeAsync(5_000);
  show(onYes);
  await vi.advanceTimersByTimeAsync(20);
  expect(writes).toHaveBeenCalledTimes(2);
  // The question leaves and returns again while that answer is still on its way.
  show("");
  show(onYes);
  retry.resolve();
  await vi.advanceTimersByTimeAsync(0);
  show("");
  expect(responder.answeredPromptGone).toBe(false);
  done();
});

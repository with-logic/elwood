/** A deliberate override retains native modal arbitration and cancellation (C-API-80). */
import { afterEach, expect, test, vi } from "vitest";
import { setupClaudeReceipt } from "../claude/session-delivery-fixture.ts";
import { startCodexPromptSession } from "../codex/session-prompt-fixture.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { emptyComposer, imageComposer } from "../fixtures/owned-turn/composer.ts";
import { resetAdapters } from "../fixtures/owned-turn/session.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});
const unknown = "\x1b[2J\x1b[H\x1b[?25h\x1b[?2004hUnfamiliar native target";
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const unchecked = { inputTarget: "unchecked", sendId: "explicit" } as const;
const suppressUnhandledRejection = (sent: Promise<void>) => {
  void sent.catch(() => undefined);
  return sent;
};
const tick = (ms = 450) => vi.advanceTimersByTimeAsync(ms);

test("C-API-80 aborting an unchecked prompt behind a dialog writes nothing", async () => {
  const { session, pty, receipts } = await setupClaudeReceipt();
  const control = new AbortController();
  vi.useFakeTimers();
  pty.emitData(permissionScreen);
  await tick();
  expect(session.status).toBe("blocked");
  const sent = session.sendPrompt("cancel this override", { ...unchecked, signal: control.signal });
  const rejected = expect(sent).rejects.toMatchObject({
    code: "submission_aborted",
    details: { dispatchStage: "none" },
  });
  await tick(10);
  expect(pty.writes).toEqual([]);
  control.abort();
  await tick();
  await rejected;
  pty.emitData(emptyComposer("claude"));
  await tick(2_000);
  expect(pty.writes).toEqual([]);
  expect(receipts).toEqual([]);
});

test("C-API-80 aborting after the unchecked paste suppresses the delayed Enter", async () => {
  const { session, pty, receipts } = await setupClaudeReceipt();
  const control = new AbortController();
  vi.useFakeTimers();
  pty.emitData(unknown);
  await tick();
  const sent = session.sendPrompt("cancel this override", { ...unchecked, signal: control.signal });
  const rejected = expect(sent).rejects.toMatchObject({
    code: "submission_aborted",
    details: { dispatchStage: "paste" },
  });
  await tick(10);
  expect(pty.writes).toEqual([paste("cancel this override")]);
  control.abort();
  await tick();
  await rejected;
  pty.emitData(emptyComposer("claude"));
  await tick(2_000);
  expect(pty.writes).toEqual([paste("cancel this override")]);
  expect(receipts).toEqual([]);
});

test.each([
  "claude",
  "codex",
] as const)("C-API-80 %s holds the unchecked Enter if a native dialog interrupts the paste", async (agent) => {
  const { session, pty } = await (agent === "claude"
    ? setupClaudeReceipt
    : startCodexPromptSession)();
  vi.useFakeTimers();
  pty.emitData(unknown);
  await tick();
  const sent = suppressUnhandledRejection(
    session.sendPrompt("verify dialog interleave", unchecked),
  );
  await tick(10);
  expect(pty.writes).toEqual([paste("verify dialog interleave")]);
  pty.emitData(agent === "claude" ? permissionScreen : codexCommandApprovalRender);
  await tick();
  expect(session.status).toBe("blocked");
  expect(pty.writes).toEqual([paste("verify dialog interleave")]);
  pty.emitData(emptyComposer(agent));
  await tick();
  await sent;
  expect(pty.writes).toEqual([paste("verify dialog interleave"), "\r"]);
});

test("C-API-80 a visible unchecked draft never earns a recovery Enter", async () => {
  const { session, pty } = await setupClaudeReceipt();
  vi.useFakeTimers();
  const prompt = "keep the exact draft";
  const sent = suppressUnhandledRejection(session.sendPrompt(prompt, unchecked));
  await tick(10);
  expect(pty.writes).toEqual([paste(prompt)]);
  pty.emitData(imageComposer("claude", prompt, true, ""));
  await tick(5_000);
  await sent;
  expect(pty.writes).toEqual([paste(prompt), "\r"]);
});

test("C-API-80 Claude emits one keyed receipt after an authenticated unchecked submit", async () => {
  const { session, pty, submit, receipts, order } = await setupClaudeReceipt();
  vi.useFakeTimers();
  pty.emitData(unknown);
  await tick();
  const sent = suppressUnhandledRejection(session.sendPrompt("Claude receipt", unchecked));
  await tick();
  await sent;
  expect(pty.writes).toEqual([paste("Claude receipt"), "\r"]);
  expect(receipts).toEqual([]);
  await submit("Claude receipt", "unchecked-native-turn");
  expect(receipts).toMatchObject([
    { sendId: "explicit", outcome: "delivered", turnId: "unchecked-native-turn" },
  ]);
  expect(order).toEqual(["user_message unchecked-native-turn", "delivery explicit"]);
});

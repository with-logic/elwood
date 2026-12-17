/** Unchecked PTY writes and raw-message queue behavior on unfamiliar targets (C-API-80). */
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { setupClaudeReceipt } from "../claude/session-delivery-fixture.ts";
import { startCodexPromptSession } from "../codex/session-prompt-fixture.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { emptyComposer, imageComposer } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});
const prefix = "\x1b[2J\x1b[H\x1b[?25h\x1b[?2004h";
const unknown = `${prefix}Synthetic future startup screen\r\n\r\n  Waiting for a different input layout.`;
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const unchecked = { inputTarget: "unchecked", sendId: "explicit" } as const;
const suppressUnhandledRejection = (sent: Promise<void>) => {
  void sent.catch(() => undefined);
  return sent;
};
const tick = (ms = 450) => vi.advanceTimersByTimeAsync(ms);

test.each([
  ["hidden cursor", `${unknown}\x1b[?25l`],
  ["paste mode off", `${unknown}\x1b[?2004l`],
  ["unfinished synchronized render", `\x1b[?2026h${unknown}`],
  [
    "credential screen",
    prefix + tty(capturedFrame("codex-0.174.0/startup/api-key-page-detected-70")),
  ],
] as const)("C-API-80 unchecked sends the 0.9.0 bytes with %s", async (_case, frame) => {
  const { session, pty, trySubmit } = await startCodexPromptSession();
  const receipts: ElwoodDeliveryEvent[] = [];
  session.on("delivery", (receipt) => receipts.push(receipt));
  vi.useFakeTimers();
  pty.emitData(frame);
  await tick();
  const sent = suppressUnhandledRejection(session.sendPrompt("one explicit prompt", unchecked));
  await tick();
  expect(pty.writes).toEqual([paste("one explicit prompt"), "\r"]);
  await sent;
  expect(receipts).toEqual([]);
  pty.emitData(`\x1b[?2026l${emptyComposer("codex")}`);
  await trySubmit("one explicit prompt", "explicit-native");
  await tick(3_000);
  expect(pty.writes).toEqual([paste("one explicit prompt"), "\r"]);
  expect(receipts).toMatchObject([
    { sendId: "explicit", outcome: "delivered", turnId: "explicit-native" },
  ]);
});

test("C-API-80 an occupied zero-write slot yields to unchecked and retains ordinary FIFO", async () => {
  const { session, pty, trySubmit } = await startCodexPromptSession();
  const receipts: ElwoodDeliveryEvent[] = [];
  session.on("delivery", (receipt) => receipts.push(receipt));
  vi.useFakeTimers();
  pty.emitData(unknown);
  await tick();
  const ordinary = suppressUnhandledRejection(
    session.sendMessage("first ordinary", {
      inputTargetTimeout: "never",
      sendId: "ordinary-first",
    }),
  );
  const second = suppressUnhandledRejection(session.sendMessage("second ordinary"));
  await tick();
  expect(pty.writes).toEqual([]);

  const explicit = suppressUnhandledRejection(session.sendPrompt("take the slot", unchecked));
  await tick();
  expect(pty.writes).toEqual([paste("take the slot"), "\r"]);
  await explicit;
  await trySubmit("take the slot", "explicit-first");

  pty.emitData(emptyComposer("codex"));
  await tick();
  await ordinary;
  expect(pty.writes).toEqual([paste("take the slot"), "\r", paste("first ordinary"), "\r"]);
  await trySubmit("first ordinary", "first-after-override");
  expect(receipts.filter((receipt) => receipt.sendId === "ordinary-first")).toMatchObject([
    { sendId: "ordinary-first", outcome: "delivered", turnId: "first-after-override" },
  ]);
  pty.emitData(emptyComposer("codex"));
  await tick();
  await second;
  expect(pty.writes).toEqual([
    paste("take the slot"),
    "\r",
    paste("first ordinary"),
    "\r",
    paste("second ordinary"),
    "\r",
  ]);
});

test("C-API-80 unchecked Claude attachment sends its path before a verified composer", async () => {
  const { session, pty, receipts, submit } = await setupClaudeReceipt();
  const path = fileURLToPath(new URL("../fixtures/sample.png", import.meta.url));
  vi.useFakeTimers();
  pty.emitData(unknown);
  await tick();
  const attached = suppressUnhandledRejection(
    session.sendPrompt("image caption", { ...unchecked, images: [{ path }] }),
  );
  await vi.waitFor(() => expect(pty.writes).toEqual([paste(path)]));
  pty.emitData(imageComposer("claude", "[Image #1]", true, ""));
  await tick();
  expect(pty.writes).toEqual([paste(path), paste("image caption"), "\r"]);
  await attached;
  await submit("[Image #1] image caption", "image-turn");
  expect(pty.writes).toEqual([paste(path), paste("image caption"), "\r"]);
  expect(receipts).toMatchObject([{ sendId: "explicit" }]);
});

test("C-API-80 unchecked still holds behind a physical paste and its recognized dialog", async () => {
  const { session, pty, trySubmit } = await startCodexPromptSession();
  vi.useFakeTimers();
  const first = suppressUnhandledRejection(session.sendPrompt("already writing"));
  await tick(10);
  expect(pty.writes).toEqual([paste("already writing")]);
  pty.emitData(codexCommandApprovalRender);
  await tick();
  const explicit = suppressUnhandledRejection(session.sendPrompt("override", unchecked));
  await tick();
  expect(pty.writes).toEqual([paste("already writing")]);
  pty.emitData(emptyComposer("codex"));
  await tick(900);
  await first;
  await trySubmit("already writing", "first");
  await tick();
  await explicit;
  expect(pty.writes).toEqual([paste("already writing"), "\r", paste("override"), "\r"]);
});

test("C-API-80 suspending an ordinary target wait neither settles the send nor overrides caller abort", async () => {
  const { session, pty } = await startCodexPromptSession();
  const ordinaryAbort = new AbortController();
  vi.useFakeTimers();
  pty.emitData(unknown);
  await tick();
  const held = expect(
    session.sendMessage("ordinary prompt", { signal: ordinaryAbort.signal }),
  ).rejects.toMatchObject({ code: "submission_aborted", details: { dispatchStage: "none" } });
  await tick();

  const explicit = session.sendPrompt("explicit prompt", unchecked);
  ordinaryAbort.abort();
  await tick();
  await Promise.all([held, explicit]);
  pty.emitData(emptyComposer("codex"));
  await tick();
  expect(pty.writes).toEqual([paste("explicit prompt"), "\r"]);
});

test("C-API-80 a lazy facade keeps the startup hold and forwards unchecked after readiness", async () => {
  const { facade, helper, cwd } = createFacadeFixture("claude");
  const session = await facade.start();
  const pty = helper.ptys[0]!;
  try {
    vi.useFakeTimers();
    pty.emitData(unknown);
    await tick();
    const early = suppressUnhandledRejection(facade.sendPrompt("startup", unchecked));
    await tick();
    expect(pty.writes).toEqual([]);
    pty.emitData(emptyComposer("claude"));
    await nativeHooks("claude", session, cwd, pty).ready();
    await tick();
    await early;
    pty.emitData(`${unknown}\x1b[?25l`);
    await tick();
    const later = suppressUnhandledRejection(facade.sendPrompt("explicit live prompt", unchecked));
    await tick();
    expect(pty.writes).toEqual([paste("startup"), "\r", paste("explicit live prompt"), "\r"]);
    await later;
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});

test("C-API-80 unchecked sanitizes literal control input before the bracketed paste", async () => {
  const { session, pty } = await startCodexPromptSession();
  vi.useFakeTimers();
  pty.emitData(unknown);
  await tick();
  const sent = suppressUnhandledRejection(
    session.sendPrompt("first\x1b[201~\x03middle\nlast", unchecked),
  );
  await tick();
  await sent;
  expect(pty.writes).toEqual([paste("first[201~middle\nlast"), "\r"]);
});

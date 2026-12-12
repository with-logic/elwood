/** Cancel held input and take over without a duplicate native submission (C-API-79). */
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { setupClaudeReceipt } from "../claude/session-delivery-fixture.ts";
import { startCodexPromptSession } from "../codex/session-prompt-fixture.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { resetAdapters } from "../fixtures/owned-turn/session.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});

const unfamiliar = "\x1b[2J\x1b[H\x1b[?25h\x1b[?2004hUnfamiliar native input surface";
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const payload = "one prompt after cancellation";
const aborted = (dispatchStage: "none" | "paste" | "submitted") =>
  expect.objectContaining({ code: "submission_aborted", details: { dispatchStage } });

test.each([
  ["hidden cursor", "\x1b[?25l"],
  ["disabled bracketed paste", "\x1b[?2004l"],
])("C-API-79 abort permits one raw fallback with a %s", async (_label, mode) => {
  const { session, pty, trySubmit } = await startCodexPromptSession();
  const receipts = vi.fn();
  const echo = vi.fn();
  session.on("delivery", receipts);
  session.on("activity", (event) => {
    if (event.kind === "user_message" && event.text === payload) echo();
  });
  vi.useFakeTimers();
  pty.emitData(unfamiliar + mode);
  await vi.advanceTimersByTimeAsync(100);
  const ordinary = new AbortController();
  const ordinaryDone = vi.fn();
  void session
    .sendMessage(payload, { signal: ordinary.signal, sendId: "ordinary" })
    .then(ordinaryDone, ordinaryDone);
  await vi.advanceTimersByTimeAsync(250);
  expect(ordinaryDone).not.toHaveBeenCalled();
  ordinary.abort();
  await vi.advanceTimersByTimeAsync(100);
  expect(ordinaryDone).toHaveBeenCalledExactlyOnceWith(aborted("none"));
  const force = new AbortController();
  const forceDone = vi.fn();
  void session
    .sendPrompt(payload, { inputTarget: "force", signal: force.signal, sendId: "force" })
    .then(forceDone, forceDone);
  await vi.advanceTimersByTimeAsync(250);
  expect(forceDone).not.toHaveBeenCalled();
  expect(pty.writes).toEqual([]);
  force.abort();
  await vi.advanceTimersByTimeAsync(100);
  expect(forceDone).toHaveBeenCalledExactlyOnceWith(aborted("none"));

  await session.sendKeys(paste(payload));
  await session.sendKeys("\r");
  pty.emitData(emptyComposer("codex"));
  await vi.advanceTimersByTimeAsync(2_000);
  await trySubmit(payload);
  expect(pty.writes).toEqual([paste(payload), "\r"]);
  expect(echo).toHaveBeenCalledOnce();
  expect(receipts).not.toHaveBeenCalled();
});

test("C-API-79 abort releases a queue slot held by ordinary input", async () => {
  const { session, pty, trySubmit } = await startCodexPromptSession();
  const receipts = vi.fn();
  session.on("delivery", receipts);
  vi.useFakeTimers();
  pty.emitData(unfamiliar);
  await vi.advanceTimersByTimeAsync(100);
  const ordinary = new AbortController();
  const ordinaryDone = vi.fn();
  void session
    .sendMessage(payload, { signal: ordinary.signal, sendId: "ordinary" })
    .then(ordinaryDone, ordinaryDone);
  await vi.advanceTimersByTimeAsync(100);
  const queued = new AbortController();
  const queuedDone = vi.fn();
  void session
    .sendPrompt(payload, { inputTarget: "force", signal: queued.signal, sendId: "queued" })
    .then(queuedDone, queuedDone);
  queued.abort();
  await vi.advanceTimersByTimeAsync(100);
  expect(queuedDone).toHaveBeenCalledExactlyOnceWith(aborted("none"));
  const forced = session.sendPrompt(payload, {
    inputTarget: "force",
    signal: new AbortController().signal,
    sendId: "force",
  });
  const forceDone = vi.fn();
  void forced.then(forceDone, forceDone);
  await vi.advanceTimersByTimeAsync(250);
  expect(ordinaryDone).not.toHaveBeenCalled();
  expect(forceDone).not.toHaveBeenCalled();
  expect(pty.writes).toEqual([]);
  ordinary.abort();
  await vi.advanceTimersByTimeAsync(400);
  expect(ordinaryDone).toHaveBeenCalledExactlyOnceWith(aborted("none"));
  expect(forceDone).toHaveBeenCalledExactlyOnceWith(undefined);
  await trySubmit(payload);
  pty.emitData(emptyComposer("codex"));
  await vi.advanceTimersByTimeAsync(2_000);
  expect(pty.writes).toEqual([paste(payload), "\r"]);
  expect(receipts).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ outcome: "delivered", sendId: "force" }),
  );
});

test("C-API-79 abort on the pre-write status edge leaves no draft to clean up", async () => {
  const { session, pty, trySubmit } = await startCodexPromptSession();
  vi.useFakeTimers();
  const cancel = new AbortController();
  const off = session.on("status", ({ status }) => {
    if (status === "running") cancel.abort();
  });
  try {
    const settled = vi.fn();
    void session.sendMessage(payload, { signal: cancel.signal }).then(settled, settled);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settled).toHaveBeenCalledExactlyOnceWith(aborted("none"));
    expect(pty.writes).toEqual([]);
    await session.sendKeys(paste(payload));
    await session.sendKeys("\r");
    await trySubmit(payload);
    pty.emitData(emptyComposer("codex"));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(pty.writes).toEqual([paste(payload), "\r"]);
  } finally {
    off();
  }
});

test.each([
  { key: paste(payload), stage: "paste", expected: [paste(payload)] },
  { key: "\r", stage: "submitted", expected: [paste(payload), "\r"] },
] as const)("C-API-79 reports $stage when abort races a physical write", async ({
  key,
  stage,
  expected,
}) => {
  const { session, pty } = await startCodexPromptSession();
  vi.useFakeTimers();
  const cancel = new AbortController();
  const write = pty.write.bind(pty);
  vi.spyOn(pty, "write").mockImplementation((data) => {
    write(data);
    if (data === key) cancel.abort();
  });
  const settled = vi.fn();
  void session.sendGuidance(payload, { signal: cancel.signal }).then(settled, settled);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(settled).toHaveBeenCalledExactlyOnceWith(aborted(stage));
  pty.emitData(emptyComposer("codex"));
  await vi.advanceTimersByTimeAsync(2_000);
  expect(pty.writes.filter((data) => data === paste(payload) || data === "\r")).toEqual(expected);
});

test("C-API-79 abort after an image path reaches the PTY reports paste", async () => {
  const { session, pty, receipts } = await setupClaudeReceipt();
  const path = fileURLToPath(new URL("../fixtures/sample.png", import.meta.url));
  const cancel = new AbortController();
  const write = pty.write.bind(pty);
  const pastedImage = Promise.withResolvers<void>();
  const attachment = paste(path);
  vi.spyOn(pty, "write").mockImplementation((data) => {
    write(data);
    if (data !== attachment) return;
    cancel.abort();
    pastedImage.resolve();
  });
  const sent = session.sendPrompt(payload, {
    images: [{ path }],
    sendId: "cancelled-image",
    signal: cancel.signal,
  });
  const rejected = expect(sent).rejects.toMatchObject({
    code: "submission_aborted",
    details: { dispatchStage: "paste" },
  });
  await pastedImage.promise;
  await rejected;
  expect(pty.writes.filter((data) => data.startsWith("\x1b[200~") || data === "\r")).toEqual([
    attachment,
  ]);
  expect(receipts).toEqual([]);
});

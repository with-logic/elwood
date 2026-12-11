/** Preserve physical write authority at auxiliary dispatch sites (PRD §5.3, C-PTY-09). */
import { expect, onTestFinished, test, vi } from "vitest";
import { runSessionLogin } from "../../src/claude/login/session-login.ts";
import { ControlQueue } from "../../src/core/control-queue/index.ts";
import { sendObservedImage } from "../../src/core/images/chip-wait.ts";
import { preparePasteNudges } from "../../src/core/input/paste-nudge.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import { resizeRepaintMs } from "../../src/terminal/resize-repaint.ts";

const cleared = "\x1b[2J\x1b[H";
const pasteCode =
  "Authenticate your account at:\r\nhttps://claude.ai/oauth/x\r\nPaste code here > ";

function pane() {
  const write = vi.fn();
  const terminal = createHeadlessTerminal({ cols: 80, rows: 24 }, write);
  onTestFinished(() => terminal.dispose());
  return { terminal, write };
}

function useClock() {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

test("C-PTY-09 an image key uses the chip count after the latest resize", async () => {
  const { terminal, write } = pane();
  await terminal.writeOutput("› [Image #1]");
  useClock();
  const read = terminal.snapshot.bind(terminal);
  const snapshot = vi.spyOn(terminal, "snapshot").mockImplementationOnce(() => {
    const before = read();
    terminal.resize({ cols: 80, rows: 22 });
    void terminal.writeOutput(`${cleared}› [Image #1] [Image #2]`);
    return before;
  });
  const sending = sendObservedImage(terminal, "attach", undefined, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(1);
  expect(snapshot).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(resizeRepaintMs);
  await expect(sending).resolves.toBe(2);
  expect(write).toHaveBeenCalledExactlyOnceWith("attach");
});

test("C-PTY-09 a resize invalidates the proof for a recovery Enter", async () => {
  const { terminal, write } = pane();
  await terminal.writeOutput("› staged");
  useClock();
  const staged = vi
    .fn(() => terminal.snapshot().text.includes("staged"))
    .mockImplementationOnce(() => {
      terminal.resize({ cols: 80, rows: 22 });
      void terminal.writeOutput(`${cleared}› next composer`);
      return true;
    });
  const delayMs = 50;
  const recovery = preparePasteNudges(
    terminal,
    { prepareStaged: () => staged },
    "staged",
    undefined,
    delayMs,
    undefined,
    undefined,
    (prepare) => {
      prepare();
      return terminal.sendInput("\r");
    },
  );
  recovery?.start();
  await vi.advanceTimersByTimeAsync(delayMs);
  expect(staged).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(resizeRepaintMs + delayMs);
  expect(terminal.snapshot().text).toContain("next composer");
  expect(write).not.toHaveBeenCalled();
});

function startLogin(provideCode: () => string) {
  const { terminal, write } = pane();
  const queue = new ControlQueue(
    () => Promise.resolve(),
    () => new Error("closed"),
    () => {},
  );
  queue.markReady();
  const result = runSessionLogin(
    { terminal, controlQueue: queue, blocked: () => false, onReady: () => () => {} },
    { provideCode, timeoutMs: 3_000 },
  );
  return { terminal, write, result };
}

test("C-PTY-09 login cleanup does not Escape an authorization frame invalidated by resize", async () => {
  let cancelling = false;
  const { terminal, write, result } = startLogin(() => {
    cancelling = true;
    throw new Error("code unavailable");
  });
  const failed = expect(result).rejects.toMatchObject({ code: "login_failed" });
  await expect.poll(() => write.mock.calls.flat()).toEqual(["/login", "\r"]);
  const read = terminal.snapshot.bind(terminal);
  vi.spyOn(terminal, "snapshot").mockImplementation(() => {
    const before = read();
    if (cancelling) terminal.resize({ cols: 80, rows: 22 });
    return before;
  });
  await terminal.writeOutput(pasteCode);
  await failed;
  expect(cancelling).toBe(true);
  expect(terminal.size.rows).toBe(22);
  expect(write.mock.calls.flat()).toEqual(["/login", "\r"]);
});

test("C-PTY-09 login rechecks the code prompt after the resize repaint", async () => {
  const feedCode = vi.fn();
  const { terminal, write, result } = startLogin(feedCode);
  const failed = expect(result).rejects.toMatchObject({ code: "login_failed" });
  await expect.poll(() => write.mock.calls.flat()).toEqual(["/login", "\r"]);
  feedCode.mockImplementation(() => {
    terminal.resize({ cols: 80, rows: 22 });
    void terminal.writeOutput(`${cleared}❯ plain composer`);
    return "code";
  });
  await terminal.writeOutput(pasteCode);
  await failed;
  expect(feedCode).toHaveBeenCalledOnce();
  expect(write.mock.calls.flat()).toEqual(["/login", "\r"]);
});

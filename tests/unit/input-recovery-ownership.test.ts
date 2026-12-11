/** New input evidence can invalidate a physical recovery Enter (C-CLAUDE-31, C-API-56). */
import { afterEach, expect, test, vi } from "vitest";
import {
  pasteNudgeDelayMs,
  pasteSettleDelayMs,
  writeQueuedInput,
} from "../../src/core/input/index.ts";
import type { PasteGuard } from "../../src/core/input/paste-guard.ts";
import { callerInputIntervention } from "../../src/core/models/intervention.ts";
import { attachPtyTerminal } from "../../src/terminal/headless.ts";
import { FakePty } from "../helpers/fake-pty.ts";

afterEach(() => vi.useRealTimers());

const paste = "\x1b[200~held\x1b[201~";

test("C-CLAUDE-31 a raw edit delivered during recovery checking cancels Enter", async () => {
  vi.useFakeTimers();
  const terminal = { sendInput: vi.fn() };
  const cancel = new AbortController();
  const sending = writeQueuedInput(
    terminal,
    "held",
    "pasted_input",
    { prepareStaged: () => () => true },
    cancel.signal,
    undefined,
    undefined,
    undefined,
    (phase) => {
      if (phase === "recovery") cancel.abort(callerInputIntervention());
      return true;
    },
  );
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
  await sending;
  await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs);
  expect(cancel.signal.aborted).toBe(true);
  expect(terminal.sendInput.mock.calls).toEqual([[paste], ["\r"]]);
});

test("C-API-56 a dialog delivered during recovery checking withholds Enter", async () => {
  vi.useFakeTimers();
  const terminal = { sendInput: vi.fn() };
  const forwardPasteEnter = vi.fn<NonNullable<PasteGuard["forwardPasteEnter"]>>((forward) =>
    forward(),
  );
  let dialogOpen = false;
  const showDialog = vi.fn(() => {
    dialogOpen = true;
    return true;
  });
  const sending = writeQueuedInput(
    terminal,
    "held",
    "pasted_input",
    { prepareStaged: () => () => true, blocked: () => dialogOpen, forwardPasteEnter },
    undefined,
    undefined,
    undefined,
    undefined,
    (phase) => {
      if (phase !== "recovery") return true;
      if (showDialog.mock.calls.length > 0) return true;
      return showDialog();
    },
  );
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
  await sending;
  await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs);
  expect(showDialog).toHaveBeenCalledOnce();
  expect(terminal.sendInput.mock.calls).toEqual([[paste], ["\r"]]);
  dialogOpen = false;
  await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs);
  expect(terminal.sendInput.mock.calls).toEqual([[paste], ["\r"], ["\r"]]);
  expect(forwardPasteEnter.mock.calls.map(([, enter]) => enter.phase)).toEqual([
    "first",
    "recovery",
  ]);
});

test("C-CLAUDE-31 a failing background recovery predicate cannot reject an unowned promise", async () => {
  vi.useFakeTimers();
  const terminal = { sendInput: vi.fn() };
  const guard = vi.fn((phase: "paste" | "enter" | "recovery") => {
    if (phase === "recovery") throw new Error("recovery predicate failed");
    return true;
  });
  const onRecoveryFailure = vi.fn(() => {
    throw new Error("warning sink failed");
  });
  const sending = writeQueuedInput(
    terminal,
    "held",
    "pasted_input",
    { prepareStaged: () => () => true, onRecoveryFailure },
    undefined,
    undefined,
    undefined,
    undefined,
    guard,
  );
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
  await sending;
  await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs * 4);
  expect(guard.mock.calls).toEqual([["paste"], ["enter"], ["recovery"]]);
  expect(onRecoveryFailure).toHaveBeenCalledOnce();
  expect(terminal.sendInput.mock.calls).toEqual([[paste], ["\r"]]);
});

test("C-API-56 PTY output received inside a recovery check is rendered before Enter", async () => {
  const size = { cols: 80, rows: 24 };
  const pty = new FakePty({ size, command: "claude", args: [], cwd: "/tmp", env: {} });
  const terminal = attachPtyTerminal(size, pty, () => undefined);
  const showDialog = vi.fn(() => {
    pty.emitData("Permission required");
    return true;
  });
  try {
    vi.useFakeTimers();
    const sending = writeQueuedInput(
      terminal,
      "held",
      "pasted_input",
      {
        prepareStaged: () => () => true,
        blocked: () => terminal.snapshot().text.includes("Permission required"),
      },
      undefined,
      undefined,
      undefined,
      undefined,
      (phase) => {
        if (phase !== "recovery") return true;
        if (showDialog.mock.calls.length > 0) return true;
        return showDialog();
      },
    );
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
    await sending;
    await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs + 100);
    expect(showDialog).toHaveBeenCalledOnce();
    expect(terminal.snapshot().text).toContain("Permission required");
    expect(pty.writes).toEqual([paste, "\r"]);
    pty.emitData("\x1b[2J\x1b[HReady");
    await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs);
    expect(pty.writes).toEqual([paste, "\r", "\r"]);
  } finally {
    terminal.dispose();
  }
});

test("C-API-56 a rejected paste releases its Enter authority without an Enter", async () => {
  const sendInput = vi.fn(() => {
    throw new Error("paste rejected");
  });
  const dispose = vi.fn();
  const verify = vi.fn();
  await expect(
    writeQueuedInput({ sendInput }, "draft", "pasted_input", {
      prepareStaged: () => () => false,
      captureDraft: () => ({
        signal: new AbortController().signal,
        verify,
        dispose,
        hold: () => undefined,
        observationTimedOut: () => undefined,
        cleared: () => false,
        supersede: () => undefined,
      }),
    }),
  ).rejects.toThrow("paste rejected");
  expect(sendInput).toHaveBeenCalledExactlyOnceWith("\x1b[200~draft\x1b[201~");
  expect(verify).not.toHaveBeenCalled();
  expect(dispose).toHaveBeenCalledOnce();
});

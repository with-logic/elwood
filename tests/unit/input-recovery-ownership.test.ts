/** New input evidence can invalidate a physical recovery Enter (C-CLAUDE-31, C-API-56). */
import { afterEach, expect, test, vi } from "vitest";
import {
  pasteNudgeDelayMs,
  pasteSettleDelayMs,
  writeQueuedInput,
} from "../../src/core/input/index.ts";
import { callerInputIntervention } from "../../src/core/models/intervention.ts";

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
  let dialogOpen = false;
  const showDialog = vi.fn(() => {
    dialogOpen = true;
    return true;
  });
  const sending = writeQueuedInput(
    terminal,
    "held",
    "pasted_input",
    { prepareStaged: () => () => true, blocked: () => dialogOpen },
    undefined,
    undefined,
    undefined,
    undefined,
    (phase) => phase !== "recovery" || showDialog.mock.calls.length > 0 || showDialog(),
  );
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
  await sending;
  await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs);
  expect(showDialog).toHaveBeenCalledOnce();
  expect(terminal.sendInput.mock.calls).toEqual([[paste], ["\r"]]);
  dialogOpen = false;
  await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs);
  expect(terminal.sendInput.mock.calls).toEqual([[paste], ["\r"], ["\r"]]);
});

test("C-CLAUDE-31 a failing background recovery predicate cannot reject an unowned promise", async () => {
  vi.useFakeTimers();
  const terminal = { sendInput: vi.fn() };
  const guard = vi.fn((phase: "paste" | "enter" | "recovery") => {
    if (phase === "recovery") throw new Error("recovery predicate failed");
    return true;
  });
  const sending = writeQueuedInput(
    terminal,
    "held",
    "pasted_input",
    { prepareStaged: () => () => true },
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
  expect(terminal.sendInput.mock.calls).toEqual([[paste], ["\r"]]);
});

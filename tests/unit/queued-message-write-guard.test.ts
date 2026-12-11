/** A successor can own Claude's composer after queue dispatch (C-TURN-06). */
import { afterEach, expect, test, vi } from "vitest";
import { ControlQueue } from "../../src/core/control-queue/index.ts";
import { ComposerCleanup } from "../../src/core/input/composer-cleanup.ts";
import {
  pasteNudgeDelayMs,
  pasteSettleDelayMs,
  queuedInputSubmitter,
  writeQueuedInput,
} from "../../src/core/input/index.ts";

import { callerInputIntervention } from "../../src/core/models/intervention.ts";

afterEach(() => vi.useRealTimers());

const paste = "\x1b[200~after successor\x1b[201~";

function openMessageQueue() {
  const terminal = { sendInput: vi.fn() };
  const submit = queuedInputSubmitter(terminal, { prepareStaged: () => () => false });
  const queue = new ControlQueue(
    submit,
    () => new Error("closed"),
    () => undefined,
  );
  queue.markReady();
  return { queue, sendInput: terminal.sendInput };
}

test("C-TURN-06 a refused paste holds both physical writes", async () => {
  vi.useFakeTimers();
  const { queue, sendInput } = openMessageQueue();
  let successor = true;
  queue.captureMessageWriteGuard = () => () => !successor;
  try {
    const sending = queue.send("after successor", "message");
    void sending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    expect(sendInput).not.toHaveBeenCalled();
    successor = false;
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    expect(sendInput.mock.calls).toEqual([[paste], ["\r"]]);
    await sending;
  } finally {
    queue.close();
  }
});

test("C-TURN-06 a refused Enter holds the staged paste", async () => {
  vi.useFakeTimers();
  const { queue, sendInput } = openMessageQueue();
  let successor = false;
  sendInput.mockImplementationOnce(() => {
    successor = true;
  });
  queue.captureMessageWriteGuard = () => () => !successor;
  try {
    const submitted = vi.fn();
    const sending = queue.send("after successor", "message", undefined, { onSubmitted: submitted });
    void sending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    expect(sendInput.mock.calls).toEqual([[paste]]);
    expect(submitted).not.toHaveBeenCalled();
    successor = false;
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    expect(sendInput.mock.calls).toEqual([[paste], ["\r"]]);
    await sending;
    expect(submitted).toHaveBeenCalledOnce();
  } finally {
    queue.close();
  }
});

test("C-TURN-06 a successor revokes the old paste's recovery Enter", async () => {
  vi.useFakeTimers();
  const terminal = { sendInput: vi.fn() };
  const submit = queuedInputSubmitter(terminal, { prepareStaged: () => () => true });
  const queue = new ControlQueue(
    submit,
    () => new Error("closed"),
    () => undefined,
  );
  let successor = false;
  const guard = vi.fn(
    (phase: "paste" | "enter" | "recovery") => phase !== "recovery" || !successor,
  );
  queue.captureMessageWriteGuard = () => guard;
  try {
    queue.markReady();
    const sending = queue.send("after successor", "message");
    void sending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
    await sending;
    successor = true;
    await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs);
    expect(terminal.sendInput.mock.calls).toEqual([[paste], ["\r"]]);
    expect(guard.mock.calls).toEqual([["paste"], ["enter"], ["recovery"]]);
    successor = false;
    await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs * 4);
    expect(terminal.sendInput.mock.calls).toEqual([[paste], ["\r"]]);
  } finally {
    queue.close();
  }
});

test("C-API-56 a raw edit revokes Enter for a guarded staged message", async () => {
  vi.useFakeTimers();
  const terminal = { sendInput: vi.fn() };
  const raw = new AbortController();
  const closing = new AbortController();
  const submit = queuedInputSubmitter(terminal, { prepareStaged: () => () => false });
  new ComposerCleanup(
    terminal,
    () => false,
    closing.signal,
    () => raw.signal,
    () => undefined,
    () => () => false,
  );
  const queue = new ControlQueue(
    submit,
    () => new Error("closed"),
    () => undefined,
  );
  queue.captureMessageWriteGuard = () => (phase) => phase === "paste";
  try {
    queue.markReady();
    const rejected = expect(queue.send("after successor", "message")).rejects.toMatchObject({
      code: "wait_timeout",
    });
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    expect(terminal.sendInput.mock.calls).toEqual([[paste]]);
    raw.abort(callerInputIntervention());
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
    await rejected;
    expect(terminal.sendInput.mock.calls).toEqual([[paste]]);
  } finally {
    closing.abort();
    queue.close();
  }
});

test.each([
  "prompt",
  "guidance",
  "compact",
] as const)("C-API-31 %s keeps its existing write admission", async (kind) => {
  vi.useFakeTimers();
  const terminal = { sendInput: vi.fn() };
  const submit = queuedInputSubmitter(terminal, { prepareStaged: () => () => false });
  const queue = new ControlQueue(
    submit,
    () => new Error("closed"),
    () => undefined,
  );
  const capture = vi.fn(() => () => false);
  queue.captureMessageWriteGuard = capture;
  try {
    queue.markReady();
    const sending = queue.send("after successor", kind);
    void sending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    await sending;
    expect(capture).not.toHaveBeenCalled();
    expect(terminal.sendInput.mock.calls).toEqual([
      [kind === "compact" ? "after successor" : paste],
      ["\r"],
    ]);
  } finally {
    queue.close();
  }
});

test("C-API-37 a synchronous dialog opened by the successor check holds physical Enter", async () => {
  vi.useFakeTimers();
  const terminal = { sendInput: vi.fn() };
  let dialog = false;
  const openDialog = vi.fn(() => {
    dialog = true;
    return true;
  });
  const operation = writeQueuedInput(
    terminal,
    "after successor",
    "pasted_input",
    { prepareStaged: () => () => false, blocked: () => dialog },
    undefined,
    undefined,
    undefined,
    undefined,
    (phase) => phase !== "enter" || openDialog.mock.calls.length > 0 || openDialog(),
  );
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
  expect(terminal.sendInput.mock.calls).toEqual([[paste]]);
  dialog = false;
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
  await operation;
  expect(terminal.sendInput.mock.calls).toEqual([[paste], ["\r"]]);
});

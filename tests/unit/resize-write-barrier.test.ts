/** A resize invalidates the queued input proof at dispatch (PRD §5.3, C-PTY-09). */
import { expect, test, vi } from "vitest";
import { pasteSettleDelayMs, writeQueuedInput } from "../../src/core/input/index.ts";
import { sendPickerInput } from "../../src/core/models/input.ts";
import { guardedNonTrustAutomationWrite } from "../../src/core/startup/barrier.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import { resizeRepaintMs } from "../../src/terminal/resize-repaint.ts";

test("C-PTY-09 a resize after observation still withholds the queued Enter", async () => {
  const writes: (string | Uint8Array)[] = [];
  const terminal = createHeadlessTerminal({ cols: 80, rows: 24 }, (data) => writes.push(data));
  await terminal.writeOutput("old composer");
  vi.useFakeTimers();
  try {
    let scheduledResize = false;
    const sent = writeQueuedInput(terminal, "draft", "pasted_input", {
      prepareStaged: () => () => false,
      blocked: () => {
        if (writes.length === 1 && !scheduledResize) {
          scheduledResize = true;
          queueMicrotask(() => terminal.resize({ cols: 80, rows: 22 }));
        }
        return false;
      },
    });
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
    expect(scheduledResize).toBe(true);
    expect(writes).toEqual(["\u001b[200~draft\u001b[201~"]);
    await vi.advanceTimersByTimeAsync(resizeRepaintMs);
    await sent;
    expect(writes).toEqual(["\u001b[200~draft\u001b[201~", "\r"]);
  } finally {
    terminal.dispose();
    vi.useRealTimers();
  }
});

test("C-PTY-09 a resize revokes a picker key until the picker is verified again", async () => {
  const write = vi.fn();
  const terminal = createHeadlessTerminal({ cols: 80, rows: 24 }, write);
  await terminal.writeOutput("model picker");
  vi.useFakeTimers();
  try {
    const view = {
      xterm: terminal.xterm,
      snapshot: () => terminal.snapshot(),
      settled: () => terminal.settled(),
      sendInput: (input: string) => terminal.sendInput(input),
      subscribeRender: () => () => {},
      get renderFailed() {
        return terminal.renderFailed;
      },
    };
    const expected = vi
      .fn((text: string) => text.includes("model picker"))
      .mockImplementationOnce(() => {
        terminal.resize({ cols: 81, rows: 24 });
        return true;
      });
    const sending = sendPickerInput({ terminal: view }, "\r", expected);
    await vi.advanceTimersByTimeAsync(1);
    expect(expected).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(resizeRepaintMs);
    await sending;
    expect(write).toHaveBeenCalledExactlyOnceWith("\r");
    expect(expected).toHaveBeenCalledTimes(2);
  } finally {
    terminal.dispose();
    vi.useRealTimers();
  }
});

test("C-PTY-09 a resize between the observation and picker read holds the key", async () => {
  const write = vi.fn();
  const terminal = createHeadlessTerminal({ cols: 80, rows: 24 }, write);
  await terminal.writeOutput("model picker");
  vi.useFakeTimers();
  try {
    let checked = false;
    const view = {
      xterm: terminal.xterm,
      snapshot: () => terminal.snapshot(),
      settled: () => terminal.settled(),
      sendInput: (input: string) => terminal.sendInput(input),
      get renderFailed() {
        if (!checked) queueMicrotask(() => terminal.resize({ cols: 81, rows: 24 }));
        checked = true;
        return terminal.renderFailed;
      },
    };
    const expected = vi.fn((text: string) => text.includes("model picker"));
    const sending = sendPickerInput({ terminal: view }, "\r", expected);
    await vi.advanceTimersByTimeAsync(1);
    expect(checked).toBe(true);
    expect(write).not.toHaveBeenCalled();
    expect(expected).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(resizeRepaintMs);
    await sending;
    expect(write).toHaveBeenCalledExactlyOnceWith("\r");
    expect(expected).toHaveBeenCalledOnce();
  } finally {
    terminal.dispose();
    vi.useRealTimers();
  }
});

test("C-PTY-09 a startup key loses authorization if its guard starts a resize", async () => {
  const write = vi.fn();
  const terminal = createHeadlessTerminal({ cols: 80, rows: 24 }, write);
  await terminal.writeOutput("native startup prompt");
  vi.useFakeTimers();
  try {
    const send = guardedNonTrustAutomationWrite(
      terminal,
      write,
      () => terminal.snapshot().text,
      "codex",
    );
    await expect(
      send("2", () => {
        terminal.resize({ cols: 81, rows: 24 });
        return true;
      }),
    ).resolves.toBe("withheld");
    expect(write).not.toHaveBeenCalled();
  } finally {
    terminal.dispose();
    vi.useRealTimers();
  }
});

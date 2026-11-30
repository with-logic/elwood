/**
 * Cursor provenance waits for raw PTY receipt and completed renders (C-TRUST-01). A frame's
 * drawn width is the terminal's at the CLI's last render (C-CODEX-26).
 */
import { expect, test, vi } from "vitest";
import type { PtyProcess } from "../../src/pty/types.ts";
import {
  ptyColsBeforeResize,
  ptyDrawnCols,
  settledCursorVisible,
} from "../../src/terminal/cursor.ts";
import { attachPtyTerminal, createHeadlessTerminal } from "../../src/terminal/headless.ts";
import { setupTerminalPty } from "../helpers/terminal-pty.ts";

test("C-TRUST-01 visibility follows parsed cursor modes, resets, and disposal", async () => {
  const terminal = createHeadlessTerminal({ cols: 20, rows: 4 }, () => undefined);
  const visible = () => settledCursorVisible(terminal.xterm);
  try {
    expect(visible()).toBe(false);
    await terminal.writeOutput("\u001b[?25h");
    expect(visible()).toBe(true);
    const pending = terminal.writeOutput("\u001b[?25l");
    expect(visible()).toBe(false);
    await pending;
    expect(visible()).toBe(false);
    await terminal.writeOutput("\u001b[?2004h\u001b[?2004l");
    expect(visible()).toBe(false);
    await terminal.writeOutput("\u001b[!p");
    expect(visible()).toBe(true);
    await terminal.writeOutput("\u001b[?25l\u001bc");
    expect(visible()).toBe(true);
    await terminal.writeOutput("\u001b[?25;2026h");
    expect(visible()).toBe(false);
    await terminal.writeOutput("\u001b[?2026l");
    expect(visible()).toBe(true);
  } finally {
    terminal.dispose();
  }
  expect(visible()).toBe(false);
});

test("C-TRUST-01 one oversized PTY receipt stays invalid until its staged tail renders", async () => {
  vi.useFakeTimers();
  let emit: (data: string) => void = () => undefined;
  const pty: PtyProcess = {
    pid: 1,
    onData(handler) {
      emit = handler;
      return () => undefined;
    },
    onExit: () => () => undefined,
    write() {},
    resize: () => "resized",
    kill() {},
  };
  const observations: boolean[] = [];
  const terminal = attachPtyTerminal({ cols: 20, rows: 4 }, pty, (_, current) => {
    observations.push(settledCursorVisible(current.xterm));
  });
  try {
    emit(`${" ".repeat(65_536)}\u001b[?25l`);
    // Parse the full batch at time zero, before PtyOutput's four-ms tail flush.
    await vi.advanceTimersByTimeAsync(0);
    expect(observations).toEqual([false]);
    await vi.advanceTimersByTimeAsync(10);
    expect(observations).toEqual([false, false]);
  } finally {
    terminal.dispose();
    vi.useRealTimers();
  }
});

test("C-TRUST-01 staged PTY bytes invalidate cursor proof before batch rendering", async () => {
  let emit: (data: string) => void = () => undefined;
  const pty: PtyProcess = {
    pid: 1,
    onData(handler) {
      emit = handler;
      return () => undefined;
    },
    onExit: () => () => undefined,
    write() {},
    resize: () => "resized",
    kill() {},
  };
  const observations: boolean[] = [];
  const terminal = attachPtyTerminal({ cols: 20, rows: 4 }, pty, (_, current) => {
    observations.push(settledCursorVisible(current.xterm));
  });
  try {
    emit("\u001b[?25h");
    await terminal.settled();
    expect(observations).toEqual([true]);
    emit("");
    expect(settledCursorVisible(terminal.xterm)).toBe(true);
    emit("\u001b[?25l");
    expect(settledCursorVisible(terminal.xterm)).toBe(false);
    await terminal.settled();
    expect(observations).toEqual([true, false]);
    emit(`\u001b[?25h${" ".repeat(65_536)}`);
    emit("\u001b[?25l");
    await terminal.settled();
    expect(observations.slice(2).length).toBeGreaterThan(1);
    expect(observations.slice(2).every((visible) => !visible)).toBe(true);
    const first = terminal.writeOutput("\u001b[?25h");
    const later = terminal.writeOutput("\u001b[?25l");
    await Promise.all([first, later]);
    expect(settledCursorVisible(terminal.xterm)).toBe(false);
  } finally {
    terminal.dispose();
  }
});

test("C-CODEX-26 a frame's drawn width is the terminal's at the CLI's last render", async () => {
  const { terminal, emit } = setupTerminalPty();
  expect(ptyDrawnCols(terminal)).toBe(40); // the width the CLI starts at
  expect(ptyColsBeforeResize(terminal)).toBeUndefined();
  emit("painted");
  await terminal.settled();
  terminal.resize({ cols: 30, rows: 5 });
  terminal.resize({ cols: 30, rows: 6 });
  expect(ptyColsBeforeResize(terminal)).toBe(40);
  await terminal.writeOutput(" host"); // Elwood's own output is no frame the CLI drew
  expect(ptyDrawnCols(terminal)).toBe(40); // not repainted since the resize
  emit(" repainted");
  await terminal.settled();
  expect(ptyDrawnCols(terminal)).toBe(30);
  terminal.resize({ cols: 50, rows: 5 });
  expect(ptyColsBeforeResize(terminal)).toBe(30);
  terminal.dispose();
  expect(ptyColsBeforeResize(terminal)).toBeUndefined();
  expect(ptyDrawnCols(terminal)).toBe(50); // a disposed terminal tracks no renders
});

test("C-CODEX-26 output that waits to render keeps the width it arrived at", async () => {
  const { terminal, emit } = setupTerminalPty();
  emit("painted"); // staged for its render batch
  terminal.resize({ cols: 30, rows: 5 });
  await terminal.settled();
  expect(ptyDrawnCols(terminal)).toBe(40); // the CLI wrote it for 40 columns
  terminal.dispose();
});

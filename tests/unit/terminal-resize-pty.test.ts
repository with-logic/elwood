/** Synthetic resize wakes observe only completed native PTY frames (C-PTY-09). */
import { afterEach, expect, test, vi } from "vitest";
import { repaintPending } from "../../src/terminal/cursor.ts";
import { setupTerminalPty } from "../helpers/terminal-pty.ts";

afterEach(() => vi.useRealTimers());

test("C-PTY-09 host output does not open a repaint window before the CLI paints", async () => {
  const observer = vi.fn();
  const { terminal } = setupTerminalPty(observer);
  try {
    await terminal.writeOutput("host-only note");
    vi.useFakeTimers();
    terminal.resize({ cols: 48, rows: 8 });
    expect(repaintPending(terminal)).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    expect(observer).not.toHaveBeenCalled();
  } finally {
    terminal.dispose();
  }
});

test("C-PTY-09 control-only PTY output leaves the first resize free to settle", async () => {
  const { terminal, emit } = setupTerminalPty();
  try {
    emit("\x1b[?10");
    emit("00h\x1b]0;title\x07");
    await terminal.settled();
    vi.useFakeTimers();
    terminal.resize({ cols: 48, rows: 8 });
    expect(repaintPending(terminal)).toBe(false);

    emit("first paint");
    terminal.resize({ cols: 50, rows: 8 });
    expect(repaintPending(terminal)).toBe(true);
    const settled = terminal.settled();
    await vi.advanceTimersByTimeAsync(300);
    await settled;
    expect(repaintPending(terminal)).toBe(false);
  } finally {
    terminal.dispose();
  }
});

test("C-PTY-09 the resize timer leaves classification to newer undrawn PTY output", async () => {
  const seen: (string | undefined)[] = [];
  const { terminal, emit } = setupTerminalPty((data) => seen.push(data));
  try {
    emit("drawn");
    await terminal.settled();
    vi.useFakeTimers();
    terminal.resize({ cols: 48, rows: 8 });
    const write = terminal.xterm.write.bind(terminal.xterm);
    const held: (() => void)[] = [];
    vi.spyOn(terminal.xterm, "write").mockImplementationOnce((data, done) => {
      held.push(() => write(data, done));
    });
    emit("newer");
    const drained = terminal.settled();
    await vi.advanceTimersByTimeAsync(300);
    expect(held).toHaveLength(1);
    expect(seen).toEqual(["drawn"]);
    held[0]!();
    await vi.advanceTimersByTimeAsync(0);
    await drained;
    expect(seen).toEqual(["drawn", "newer"]);
  } finally {
    terminal.dispose();
  }
});

test("C-PTY-09 the resize timer leaves classification to the end of a synchronized update", async () => {
  const seen: (string | undefined)[] = [];
  const { terminal, emit } = setupTerminalPty((data) => seen.push(data));
  const open = "\u001b[?2026hpartial";
  const close = "complete\u001b[?2026l";
  try {
    emit("drawn");
    await terminal.settled();
    vi.useFakeTimers();
    terminal.resize({ cols: 48, rows: 8 });
    emit(open);
    void terminal.settled();
    await vi.advanceTimersByTimeAsync(300);
    expect(terminal.xterm.modes.synchronizedOutputMode).toBe(true);
    expect(seen).toEqual(["drawn", open]);
    emit(close);
    const drained = terminal.settled();
    await vi.advanceTimersByTimeAsync(0);
    await drained;
    expect(seen).toEqual(["drawn", open, close]);
  } finally {
    terminal.dispose();
  }
});

test("C-PTY-09 a render failure cannot strand the resize notification", async () => {
  const seen: (string | undefined)[] = [];
  const { terminal, emit } = setupTerminalPty((data) => seen.push(data));
  try {
    emit("drawn");
    await terminal.settled();
    vi.useFakeTimers();
    terminal.resize({ cols: 48, rows: 8 });
    vi.spyOn(terminal.xterm, "write").mockImplementationOnce(() => {
      throw new Error("Failed to draw");
    });
    emit("undrawable");
    const drained = terminal.settled();
    expect(terminal.renderFailed).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    await drained;
    expect(seen).toEqual(["drawn", undefined]);
  } finally {
    terminal.dispose();
  }
});

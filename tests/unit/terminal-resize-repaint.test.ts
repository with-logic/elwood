/**
 * After Elwood resizes a terminal the CLI has painted, no frame is settled until the CLI's
 * repaint has had time to land: 300 ms after the last resize that changed the size
 * (C-PTY-09, PRD §5.3).
 */
import { afterEach, expect, test, vi } from "vitest";
import {
  ptyDrawnCols,
  repaintGeneration,
  repaintPending,
  settledLiveSnapshot,
  subscribeRender,
} from "../../src/terminal/cursor.ts";
import { createHeadlessTerminal, type ElwoodTerminal } from "../../src/terminal/headless.ts";
import { resizeRepaintMs } from "../../src/terminal/resize-repaint.ts";
import { setupTerminalPty } from "../helpers/terminal-pty.ts";

afterEach(() => {
  vi.useRealTimers();
});

/** A painted 20x4 terminal, then fake timers: xterm draws output on real ones. */
async function painted() {
  const terminal = createHeadlessTerminal({ cols: 20, rows: 4 }, () => undefined);
  await terminal.writeOutput("painted");
  vi.useFakeTimers();
  return terminal;
}

/** Whether `terminal.settled()`, called now, has resolved. */
function settling(terminal: ElwoodTerminal) {
  let done = false;
  void terminal.settled().then(() => {
    done = true;
  });
  return () => done;
}

test("C-PTY-09 a resize leaves no frame settled until the CLI's repaint has had time to land", async () => {
  const terminal = await painted();
  try {
    terminal.resize({ cols: 30, rows: 5 });
    const done = settling(terminal);
    await vi.advanceTimersByTimeAsync(299);
    expect(settledLiveSnapshot(terminal)).toBeUndefined();
    expect(done()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done()).toBe(true);
    expect(settledLiveSnapshot(terminal)).toMatchObject({ cols: 30, rows: 5 });
  } finally {
    terminal.dispose();
  }
});

test("C-PTY-09 a drag keeps frames unsettled until the repaint after its last resize", async () => {
  const terminal = await painted();
  try {
    terminal.resize({ cols: 24, rows: 4 });
    const done = settling(terminal);
    for (const cols of [28, 32]) {
      await vi.advanceTimersByTimeAsync(200);
      terminal.resize({ cols, rows: 4 });
    }
    await vi.advanceTimersByTimeAsync(200);
    expect(settledLiveSnapshot(terminal)).toBeUndefined();
    expect(done()).toBe(false);
    await vi.advanceTimersByTimeAsync(resizeRepaintMs - 200);
    expect(settledLiveSnapshot(terminal)).toMatchObject({ cols: 32 });
    expect(done()).toBe(true);
  } finally {
    terminal.dispose();
  }
});

test("C-PTY-09 a resize while settled() waits for output to draw waits out its repaint too", async () => {
  const terminal = await painted();
  try {
    void terminal.writeOutput(" more"); // drawn on the next timer tick
    const done = settling(terminal);
    terminal.resize({ cols: 30, rows: 5 });
    await vi.advanceTimersByTimeAsync(resizeRepaintMs - 1);
    expect(settledLiveSnapshot(terminal)).toBeUndefined();
    expect(done()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done()).toBe(true);
  } finally {
    terminal.dispose();
  }
});

test("C-PTY-09 a resize to the same size, or before any output, waits for no repaint", async () => {
  const terminal = await painted();
  const blank = createHeadlessTerminal({ cols: 20, rows: 4 }, () => undefined);
  try {
    terminal.resize({ cols: 20, rows: 4 });
    expect(settledLiveSnapshot(terminal)).toBeDefined();
    expect(repaintPending(terminal)).toBe(false);
    blank.resize({ cols: 30, rows: 5 });
    expect(repaintPending(blank)).toBe(false);
    const done = settling(blank);
    await vi.advanceTimersByTimeAsync(0);
    expect(done()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    terminal.dispose();
    blank.dispose();
  }
});

test("C-PTY-09 the wait ends with a render: its listeners, then the PTY render observer", async () => {
  const seen: string[] = [];
  const { terminal, emit } = setupTerminalPty((data) => seen.push(data ?? "observer: no data"));
  try {
    emit("painted");
    await terminal.settled(); // xterm draws on real timers
    vi.useFakeTimers();
    subscribeRender(terminal, () => seen.push("listener"));
    terminal.resize({ cols: 30, rows: 5 });
    await vi.advanceTimersByTimeAsync(resizeRepaintMs - 1);
    expect(seen).toEqual(["painted"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual(["painted", "listener", "observer: no data"]);
    expect(settledLiveSnapshot(terminal)).toMatchObject({ cols: 30, rows: 5 });
  } finally {
    terminal.dispose();
  }
});

test("C-PTY-09 disposing the terminal releases what waits for its repaint", async () => {
  const observer = vi.fn();
  const { terminal, emit } = setupTerminalPty(observer);
  emit("painted");
  await terminal.settled();
  vi.useFakeTimers();
  terminal.resize({ cols: 30, rows: 5 });
  const settled = terminal.settled();
  expect(repaintPending(terminal)).toBe(true);
  terminal.dispose();
  await settled;
  expect(repaintGeneration(terminal)).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(observer).toHaveBeenCalledTimes(1); // the paint, and no wake after disposal
});

test("C-CODEX-26 a frame's drawn width is the terminal's at the CLI's last render", async () => {
  const { terminal, emit } = setupTerminalPty(() => undefined);
  expect(ptyDrawnCols(terminal)).toBe(40); // the width the CLI starts at
  emit("painted");
  await terminal.settled();
  terminal.resize({ cols: 30, rows: 5 });
  expect(ptyDrawnCols(terminal)).toBe(40); // not repainted since the resize
  emit(" repainted");
  await terminal.settled();
  expect(ptyDrawnCols(terminal)).toBe(30);
  terminal.resize({ cols: 50, rows: 5 });
  terminal.dispose();
  expect(ptyDrawnCols(terminal)).toBe(50); // a disposed terminal tracks no renders
});

test("C-PTY-09 a throwing observer cannot interrupt the repaint timer wake", async () => {
  const seen: string[] = [];
  const { terminal, emit } = setupTerminalPty((data) => {
    if (data !== undefined) return;
    seen.push("observer");
    throw new Error("PTY render observer failed");
  });
  try {
    emit("painted");
    await terminal.settled();
    vi.useFakeTimers();
    subscribeRender(terminal, () => {
      throw new Error("render listener failed");
    });
    subscribeRender(terminal, () => seen.push("listener"));
    terminal.resize({ cols: 30, rows: 5 });
    const settled = terminal.settled();
    await vi.advanceTimersByTimeAsync(resizeRepaintMs);
    await settled;
    expect(seen).toEqual(["listener", "observer"]);
    expect(settledLiveSnapshot(terminal)).toMatchObject({ cols: 30, rows: 5 });
  } finally {
    terminal.dispose();
  }
});

/** Physical PTY paint evidence for unattended question retirement (C-QUESTION-03). */
import { expect, test } from "vitest";
import { captureNativePaintGeneration } from "../../src/terminal/cursor.ts";
import { setupTerminalPty } from "../helpers/terminal-pty.ts";

function setup() {
  const { terminal, emit } = setupTerminalPty();
  const capture = () => captureNativePaintGeneration(terminal);
  return { terminal, emit, capture, generation: capture() };
}

test("C-QUESTION-03 a coalesced title or SGR cannot advance the receipt of printable PTY data", async () => {
  const { terminal, emit, capture, generation } = setup();
  try {
    emit("prompt");
    const beforeHook = capture();
    emit("\x1b]0;title\x07\x1b[31m");
    await terminal.settled();
    expect(generation()).toBe(0);
    expect(beforeHook()).toBeUndefined();
    emit("\x1b]0;split");
    emit(" title\x07");
    await terminal.settled();
    expect(beforeHook()).toBeUndefined();
    emit("native paint");
    await terminal.settled();
    expect(beforeHook()).toBe(0);
  } finally {
    terminal.dispose();
  }
});

test("C-QUESTION-03 host paint persists through control-only, partial and host-authored clears", async () => {
  const { terminal, emit, capture } = setup();
  try {
    emit("initial");
    await terminal.settled();
    const beforeHost = capture();
    await terminal.writeOutput("\x1b[2J\x1b[Hhost prompt");
    emit("\x1b[0m");
    await terminal.settled();
    expect(beforeHost()).toBeUndefined();
    emit("\r\npartial");
    await terminal.settled();
    expect(beforeHost()).toBeUndefined();
    terminal.xterm.writeln("\x1b[2J\x1b[Hraw host prompt");
    emit("\x1b[0Jpartial");
    await terminal.settled();
    expect(beforeHost()).toBeUndefined();
    emit("\x1b[2");
    await terminal.settled();
    emit("J\x1b[H");
    await terminal.settled();
    expect(beforeHost()).toBeUndefined();
    emit("new prompt");
    await terminal.settled();
    expect(beforeHost()).toBeGreaterThan(0);
  } finally {
    terminal.dispose();
  }
});

test("C-QUESTION-03 resize alone accepts new-size paint and rejects reflow or a title", async () => {
  const { terminal, emit, capture, generation } = setup();
  try {
    emit("initial");
    await terminal.settled();
    emit("old width");
    const oldWidth = capture();
    terminal.resize({ cols: 39, rows: 5 });
    emit("\x1b]2;title\x07");
    await terminal.settled();
    expect(generation()).toBeUndefined();
    emit("at new width");
    await terminal.settled();
    expect(oldWidth()).toBeGreaterThan(0);
  } finally {
    terminal.dispose();
  }
});

test("C-QUESTION-03 a queued native erase cannot certify a later raw host write", async () => {
  const { terminal, emit, generation } = setup();
  try {
    emit("\x1b[2J\x1b[Hnative prompt");
    const queued = terminal.settled();
    const rawWrite = new Promise<void>((done) => terminal.xterm.write("host prompt", done));
    emit("\r\npartial");
    await Promise.all([queued, rawWrite, terminal.settled()]);
    expect(generation()).toBeUndefined();
    emit("\x1b[2J\x1b[Hnative redraw");
    await terminal.settled();
    expect(generation()).toBeGreaterThan(0);
  } finally {
    terminal.dispose();
  }
});

test("C-QUESTION-03 a temporary alternate-screen paint cannot certify the restored composer", async () => {
  const { terminal, emit, capture } = setup();
  try {
    emit("idle composer");
    await terminal.settled();
    const beforeSwitch = capture();
    emit("\x1b[?1049halternate paint\x1b[?1049l");
    await terminal.settled();
    expect(beforeSwitch()).toBeUndefined();
    emit("fresh composer");
    await terminal.settled();
    expect(beforeSwitch()).toBeGreaterThan(0);
  } finally {
    terminal.dispose();
  }
});

test("C-QUESTION-03 an untracked terminal supplies no native paint evidence", async () => {
  const { terminal, emit, capture, generation } = setup();
  try {
    emit("native paint");
    await terminal.settled();
    expect(generation()).toBe(0);
  } finally {
    terminal.dispose();
  }
  expect(generation()).toBeUndefined();
  const afterDisposal = capture();
  expect(afterDisposal()).toBeUndefined();
});

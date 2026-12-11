/** Physical PTY paint evidence for unattended question retirement (C-QUESTION-03). */
import { expect, test } from "vitest";
import { renderCursorOf } from "../../src/terminal/render-cursor.ts";
import { setupTerminalPty } from "../helpers/terminal-pty.ts";

function setup() {
  const { terminal, emit } = setupTerminalPty();
  const cursor = renderCursorOf(terminal.xterm)!;
  const since = (arrival: number) => cursor.nativeEvidence.paintGenerationAfter(arrival);
  return { terminal, emit, cursor, since };
}

test("C-QUESTION-03 a coalesced title or SGR cannot advance the receipt of printable PTY data", async () => {
  const { terminal, emit, cursor, since } = setup();
  try {
    emit("prompt");
    const beforeHook = cursor.arrival;
    emit("\x1b]0;title\x07\x1b[31m");
    await terminal.settled();
    expect(since(0)).toBe(0);
    expect(since(beforeHook)).toBeUndefined();
    emit("\x1b]0;split");
    emit(" title\x07");
    await terminal.settled();
    expect(since(beforeHook)).toBeUndefined();
    emit("native paint");
    await terminal.settled();
    expect(since(beforeHook)).toBe(0);
  } finally {
    terminal.dispose();
  }
});

test("C-QUESTION-03 host paint persists through control-only, partial and host-authored clears", async () => {
  const { terminal, emit, cursor, since } = setup();
  try {
    emit("initial");
    await terminal.settled();
    const beforeHost = cursor.arrival;
    await terminal.writeOutput("\x1b[2J\x1b[Hhost prompt");
    emit("\x1b[0m");
    await terminal.settled();
    expect(since(beforeHost)).toBeUndefined();
    emit("\r\npartial");
    await terminal.settled();
    expect(since(beforeHost)).toBeUndefined();
    terminal.xterm.writeln("\x1b[2J\x1b[Hraw host prompt");
    emit("\x1b[0Jpartial");
    await terminal.settled();
    expect(since(beforeHost)).toBeUndefined();
    emit("\x1b[2");
    await terminal.settled();
    emit("J\x1b[H");
    await terminal.settled();
    expect(since(beforeHost)).toBeUndefined();
    emit("new prompt");
    await terminal.settled();
    expect(since(beforeHost)).toBeGreaterThan(0);
  } finally {
    terminal.dispose();
  }
});

test("C-QUESTION-03 resize alone accepts new-size paint and rejects reflow or a title", async () => {
  const { terminal, emit, cursor, since } = setup();
  try {
    emit("initial");
    await terminal.settled();
    emit("old width");
    const oldWidth = cursor.arrival;
    terminal.resize({ cols: 39, rows: 5 });
    emit("\x1b]2;title\x07");
    await terminal.settled();
    expect(since(0)).toBeUndefined();
    emit("at new width");
    await terminal.settled();
    expect(since(oldWidth)).toBeGreaterThan(0);
  } finally {
    terminal.dispose();
  }
});

test("C-QUESTION-03 a queued native erase cannot certify a later raw host write", async () => {
  const { terminal, emit, since } = setup();
  try {
    emit("\x1b[2J\x1b[Hnative prompt");
    const queued = terminal.settled();
    const rawWrite = new Promise<void>((done) => terminal.xterm.write("host prompt", done));
    emit("\r\npartial");
    await Promise.all([queued, rawWrite, terminal.settled()]);
    expect(since(0)).toBeUndefined();
    emit("\x1b[2J\x1b[Hnative redraw");
    await terminal.settled();
    expect(since(0)).toBeGreaterThan(0);
  } finally {
    terminal.dispose();
  }
});

test("C-QUESTION-03 a temporary alternate-screen paint cannot certify the restored composer", async () => {
  const { terminal, emit, cursor, since } = setup();
  try {
    emit("idle composer");
    await terminal.settled();
    const beforeSwitch = cursor.arrival;
    emit("\x1b[?1049halternate paint\x1b[?1049l");
    await terminal.settled();
    expect(since(beforeSwitch)).toBeUndefined();
    emit("fresh composer");
    await terminal.settled();
    expect(since(beforeSwitch)).toBeGreaterThan(0);
  } finally {
    terminal.dispose();
  }
});

/** Bracketed-paste provenance at the PTY launch boundary (PRD §5.3, C-API-28). */
import { expect, test } from "vitest";
import { createLaunchHandoff, registerLaunchHandoff } from "../../src/pty/launch-handoff.ts";
import {
  inputLoopPasteEnabled,
  settledInputLoopSnapshot,
} from "../../src/terminal/launch/input-loop.ts";
import { RenderQueue } from "../../src/terminal/render-queue.ts";
import { setupTerminalPty } from "../helpers/terminal-pty.ts";

const esc = "\u001b";
const enable = `${esc}[?2004h`;
const disable = `${esc}[?2004l`;

function setup() {
  const launch = createLaunchHandoff();
  const { terminal, emit } = setupTerminalPty(undefined, undefined, (pty) =>
    registerLaunchHandoff(pty, launch),
  );
  return {
    marker: launch.marker,
    terminal,
    emit,
    enabled: () => inputLoopPasteEnabled(terminal.xterm),
  };
}

test("C-API-28 a shell enable and a split launch marker count only after a CLI enable", async () => {
  const { marker, terminal, emit, enabled } = setup();
  try {
    emit(enable + marker.slice(0, 7));
    emit(`${marker.slice(7)}CLI`);
    await terminal.settled();
    expect(terminal.xterm.modes.bracketedPasteMode).toBe(true);
    expect(enabled()).toBe(false);
    emit(`${esc}[?25h${esc}[?25;20`);
    await terminal.settled();
    emit("04h");
    await terminal.settled();
    expect(enabled()).toBe(true);
  } finally {
    terminal.dispose();
  }
  expect(enabled()).toBe(false);
});

test.each([
  ["bracketed-paste disable", disable],
  ["soft reset", `${esc}[!p`],
  ["full reset", `${esc}c`],
])("C-API-28 %s revokes the CLI's paste mode until its next enable", async (_, reset) => {
  const { marker, terminal, emit, enabled } = setup();
  try {
    emit(`${marker}${enable}CLI`);
    await terminal.settled();
    expect(enabled()).toBe(true);
    emit(reset);
    await terminal.settled();
    expect(enabled()).toBe(false);
    emit(enable);
    await terminal.settled();
    expect(enabled()).toBe(true);
  } finally {
    terminal.dispose();
  }
});

test("C-API-28 reads a CLI enable in the handoff write, after printable shell output", async () => {
  const { marker, terminal, emit, enabled } = setup();
  try {
    emit(`loading${marker}${enable}hello`);
    await terminal.settled();
    expect(enabled()).toBe(true);
    expect(terminal.snapshot().text).toContain("loadinghello");
  } finally {
    terminal.dispose();
  }
});

test("C-API-28 host-rendered mode changes never supply CLI evidence", async () => {
  const { marker, terminal, emit, enabled } = setup();
  try {
    emit(`${marker}CLI`);
    await terminal.settled();
    await terminal.writeOutput(enable);
    expect(enabled()).toBe(false);
  } finally {
    terminal.dispose();
  }
});

test("C-API-28 a private mode begun by the shell cannot be a CLI enable", async () => {
  const { marker, terminal, emit, enabled } = setup();
  try {
    emit(`${esc}[?20${marker}04h`);
    await terminal.settled();
    expect(terminal.xterm.modes.bracketedPasteMode).toBe(true);
    expect(enabled()).toBe(false);
  } finally {
    terminal.dispose();
  }
});

test("C-API-28 a launch parser boundary runs after queued writes and before the next one", async () => {
  const order: string[] = [];
  const parse: (() => void)[] = [];
  const queue = new RenderQueue((_data, parsed) => parse.push(parsed));
  const shell = queue.enqueue("shell", () => order.push("shell"));
  const tail = queue.enqueue("tail", () => order.push("tail"));
  queue.afterPendingWrites(() => order.push("first"));
  queue.afterPendingWrites(() => order.push("second"));
  const cli = queue.enqueue("CLI", () => order.push("CLI"));
  expect(parse).toHaveLength(3);
  parse[0]!();
  parse[1]!();
  parse[2]!();
  await Promise.all([shell, tail, cli]);
  expect(order).toEqual(["shell", "first", "second", "tail", "CLI"]);
});

test("C-API-28 a resize waits for fresh CLI paint and retains the CLI's paste mode", async () => {
  const { marker, terminal, emit, enabled } = setup();
  try {
    emit(`${marker}${enable}CLI`);
    await terminal.settled();
    expect(settledInputLoopSnapshot(terminal)).toBeDefined();
    terminal.resize({ cols: 60, rows: 4 });
    emit(`${esc}[?25h`);
    await terminal.settled();
    expect(settledInputLoopSnapshot(terminal)).toBeUndefined();
    emit("paint at the new size");
    await terminal.settled();
    expect(enabled()).toBe(true);
    expect(settledInputLoopSnapshot(terminal)?.text).toContain("paint at the new size");
    await terminal.writeOutput("host");
    terminal.resize({ cols: 62, rows: 4 });
    emit("later native paint");
    await terminal.settled();
    expect(enabled()).toBe(false);
    expect(settledInputLoopSnapshot(terminal)).toBeUndefined();
  } finally {
    terminal.dispose();
  }
});

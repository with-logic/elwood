/** C-SCREEN-01–03 through both public adapters, using scrubbed native renderer captures. */
import assert from "node:assert/strict";
import { afterEach, expect, test, vi } from "vitest";
import { isNonnegativeSafeInteger, isRecord, isStringArray } from "../../src/core/predicates.ts";
import { type ElwoodScreen, startClaude, startCodex } from "../../src/index.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import claudeFullOff from "../fixtures/claude-2.1.345/read-screen-fullscreen-code-mode-0.json";
import claudeFullOn from "../fixtures/claude-2.1.345/read-screen-fullscreen-code-mode-1.json";
import claudeInlineOff from "../fixtures/claude-2.1.345/read-screen-inline-code-mode-0.json";
import claudeInlineOn from "../fixtures/claude-2.1.345/read-screen-inline-code-mode-1.json";
import codexFull from "../fixtures/codex-0.175.0/read-screen-fullscreen.json";
import codexInline from "../fixtures/codex-0.175.0/read-screen-inline.json";

type Capture = { readonly live: ElwoodScreen; readonly final?: ElwoodScreen };

function screenCapture(value: unknown): ElwoodScreen {
  assert(isRecord(value), "Missing captured screen");
  const { buffer, lines, scrollback, cols, rows, cursor, outputLost } = value;
  assert(buffer === "alternate" || buffer === "normal", "Invalid captured buffer");
  assert(isStringArray(lines) && isStringArray(scrollback), "Invalid captured screen rows");
  assert(isNonnegativeSafeInteger(cols) && isNonnegativeSafeInteger(rows), "Invalid pane size");
  assert(isRecord(cursor), "Missing captured cursor");
  const { x, y, visible } = cursor;
  assert(isNonnegativeSafeInteger(x) && isNonnegativeSafeInteger(y), "Invalid cursor position");
  assert(typeof visible === "boolean" && typeof outputLost === "boolean", "Invalid capture flags");
  return { buffer, lines, scrollback, cols, rows, cursor: { x, y, visible }, outputLost };
}

function readCapture(value: unknown): Capture {
  assert(isRecord(value), "Missing renderer capture");
  const live = screenCapture(value["live"]);
  const final = value["final"];
  return final === undefined ? { live } : { live, final: screenCapture(final) };
}

const cases = [
  { name: "Claude fullscreen, Code Mode off", agent: "claude", capture: claudeFullOff },
  { name: "Claude fullscreen, Code Mode on", agent: "claude", capture: claudeFullOn },
  { name: "Claude inline, Code Mode off", agent: "claude", capture: claudeInlineOff },
  { name: "Claude inline, Code Mode on", agent: "claude", capture: claudeInlineOn },
  { name: "Codex fullscreen", agent: "codex", capture: codexFull },
  { name: "Codex inline", agent: "codex", capture: codexInline },
] as const satisfies readonly {
  readonly name: string;
  readonly agent: "claude" | "codex";
  readonly capture: unknown;
}[];

afterEach(() => {
  vi.restoreAllMocks();
  claude.resetFakes();
  codex.resetFakes();
});

function replayRows(lines: readonly string[], cursor: ElwoodScreen["cursor"]): string {
  return `${lines.join("\r\n")}\x1b[${cursor.y + 1};${cursor.x + 1}H\x1b[?25${cursor.visible ? "h" : "l"}`;
}

/** Rebuild the buffer and cursor operations from the recorded screen projection. */
function replayLive(screen: ElwoodScreen): string {
  const enter = screen.buffer === "alternate" ? "\x1b[?1049h" : "";
  return `${enter}\x1b[H${replayRows([...screen.scrollback, ...screen.lines], screen.cursor)}`;
}

function replayExit(capture: Required<Capture>): string {
  const { live, final } = capture;
  if (live.buffer === "alternate")
    return `\x1b[?1049l\x1b[H${replayRows(final.lines, final.cursor)}`;
  const scroll = "\r\n".repeat(final.scrollback.length - live.scrollback.length);
  return `\x1b[${live.rows};1H${scroll}\x1b[2J\x1b[H${replayRows(final.lines, final.cursor)}`;
}

test.each(cases)("C-SCREEN-01 C-SCREEN-02 C-SCREEN-03 $name screen replay", async (entry) => {
  const fake = entry.agent === "claude" ? claude : codex;
  const start = entry.agent === "claude" ? startClaude : startCodex;
  const capture = readCapture(entry.capture);
  const { live, final } = capture;
  fake.installFakes();
  const session = await start({
    cwd: fake.tempDir(),
    initialSize: { cols: live.cols, rows: live.rows },
  });
  const pty = fake.ptys[0]!;
  try {
    const sent = [...pty.writes];
    pty.emitData(replayLive(live));
    // readScreen must settle received bytes itself before projecting the captured frame.
    const screen = await session.readScreen({ scrollback: true });
    expect(screen).toEqual(live);
    expect((await session.readScreen()).scrollback).toEqual([]);
    expect((await session.readScreen({ scrollback: 3 })).scrollback).toEqual(
      live.scrollback.slice(-3),
    );
    expect(screen.lines[screen.cursor.y]).toBe(entry.agent === "claude" ? "❯" : "›");
    expect(screen.lines.some((row) => row.trim() === "80")).toBe(true);
    if (live.buffer === "normal") {
      session.terminal.xterm.scrollToTop();
      const viewport = session.terminal.snapshot().lines;
      const viewportY = session.terminal.xterm.buffer.active.viewportY;
      expect(viewport.some((row) => /^[^0-9]*1$/.test(row))).toBe(true);
      expect(viewport.some((row) => row.trim() === "80")).toBe(false);
      expect(await session.readScreen({ scrollback: true })).toEqual(live);
      expect(session.terminal.xterm.buffer.active.viewportY).toBe(viewportY);
    }
    expect(pty.writes).toEqual(sent);

    if (final) {
      const kill = pty.kill.bind(pty);
      vi.spyOn(pty, "kill").mockImplementation((signal) => {
        pty.emitData(replayExit({ live, final }));
        kill(signal);
      });
    }
    await session.stop();
    const stored = await session.readScreen({ scrollback: true });
    expect(stored).toEqual(final ?? live);
    expect(await session.readScreen({ scrollback: true })).toEqual(stored);
    expect((await session.readScreen({ scrollback: 3 })).scrollback).toEqual(
      stored.scrollback.slice(-3),
    );
  } finally {
    await session.stop();
  }
});

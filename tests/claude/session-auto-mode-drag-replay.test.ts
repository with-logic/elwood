/**
 * Claude 2.1.332's Auto Mode menu, delayed resize repaint and staged four-line paste
 * (C-PTY-09, C-ATTN-09, C-CLAUDE-27).
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { isClaudeAutoModeOffer } from "../../src/claude/auto-mode/offer.ts";
import { claudeStagedComposerClearance } from "../../src/claude/composer/staged-input.ts";
import { type ClaudeSessionApi, type ElwoodSessionStatus, startClaude } from "../../src/index.ts";
import { resizeRepaintMs } from "../../src/terminal/resize-repaint.ts";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import {
  idleText,
  offerOnScreen,
  offerScreen,
  offerText,
  workingText,
} from "../fixtures/offer-frames.ts";
import { nativeHooks } from "../fixtures/owned-turn/session.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const closedOverDraft = nativeFrameOutput(
  readNativeInputFrame(
    new URL("../fixtures/claude-2.1.332/offer-closed-staged.json", import.meta.url),
  ),
);
// Moving down leaves the recorded menu on its second choice.
const notNowText = offerText
  .replace("❯ 1. Yes", "  1. Yes")
  .replace("  2. Not now", "❯ 2. Not now");
// At 30 rows the bottom of the 40-row capture remains visible, with every caret 10 rows higher.
const finalRows = (text: string) => text.split("\n").slice(10).join("\n");
const mouseTracking = "\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h";
const esc = "\x1b";
const down = "\x1b[B";
const dragIntervalMs = 100;
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
let live: ClaudeSessionApi;

beforeEach(async () => {
  installFakes();
  live = await startClaude({
    cwd: tempDir(),
    permissionMode: "auto",
    initialSize: { cols: 140, rows: 40 },
  });
  await nativeHooks("claude", live, live.cwd, ptys[0]!).hook({
    hook_event_name: "InstructionsLoaded",
    file_path: "/tmp/CLAUDE.md",
    memory_type: "Project",
    load_reason: "session_start",
  });
  vi.useFakeTimers();
});

afterEach(async () => {
  vi.useRealTimers();
  try {
    await live?.teardown();
  } finally {
    resetFakes();
  }
});

test.each([
  "human",
  "automatic",
] as const)("C-PTY-09 C-CLAUDE-27 the %s offer keeps its owner through four resizes", async (owner) => {
  const pty = ptys[0]!;
  const declines: string[] = [];
  live.on("activity", (event) => {
    if (event.kind === "startup_prompt" && event.label === "auto_mode_setup")
      declines.push(event.label);
  });
  pty.emitData(offerOnScreen);
  await advance(50);
  expect(live.status).toBe("blocked");
  const statuses: ElwoodSessionStatus[] = [];
  live.on("status", (event) => statuses.push(event.status));
  const human = owner === "human";
  const originalWrites = human ? [down] : [];
  if (human) {
    await live.sendKeys(down);
    pty.emitData(offerScreen(notNowText, "\x1b[33;3H"));
    await advance(1_500);
  } else {
    // Start at 500 ms so the regular 750 ms decline check falls inside the drag.
    await advance(450);
  }

  for (const rows of [28, 32, 28, 30]) {
    await live.resize({ cols: 140, rows });
    pty.emitData(mouseTracking);
    await advance(dragIntervalMs);
    expect(pty.writes).toEqual(originalWrites);
    expect(statuses).toEqual([]);
  }
  expect(isClaudeAutoModeOffer(live.terminal.snapshot().text)).toBe(false);
  pty.emitData(
    offerScreen(finalRows(human ? notNowText : offerText), human ? "\x1b[23;3H" : "\x1b[22;3H"),
  );
  // The last drag step has already advanced one interval toward the repaint deadline.
  await advance(resizeRepaintMs - dragIntervalMs - 1);
  expect(pty.writes).toEqual(originalWrites);
  expect(statuses).toEqual([]);
  expect(declines).toEqual([]);
  await advance(1);
  if (human) {
    await advance(2_500);
    expect(live.terminal.snapshot().text).toContain("❯ 2. Not now");
    expect(live.status).toBe("blocked");
    expect(statuses).toEqual([]);
    expect(pty.writes).toEqual([down]);
    expect(declines).toEqual([]);
  } else {
    expect(pty.writes).toEqual([esc]);
    expect(statuses).toEqual([]);
    expect(declines).toEqual([]);
    pty.emitData(offerScreen(finalRows(idleText), "\x1b[28;3H\x1b[?25h"));
    await advance(2_500);
    expect(isClaudeAutoModeOffer(live.terminal.snapshot().text)).toBe(false);
    expect(live.status).toBe("ready");
    expect(declines).toEqual(["auto_mode_setup"]);
    expect(pty.writes).toEqual([esc]);
  }
});

test("C-ATTN-09 C-CLAUDE-27 a raw draft survives the decline and its Enter submits all four lines", async () => {
  const pty = ptys[0]!;
  const hooks = nativeHooks("claude", live, live.cwd, pty);
  const prompts: string[] = [];
  live.on("hook", (event) => {
    if (event.hook_event_name === "UserPromptSubmit") prompts.push(event.prompt);
  });
  const first = "Count from 1 to 15, one number per line. No tools.";
  const draft = "Check zqdraft: line one.\nLine two.\nLine three.\nReply with OK.";
  const paste = `\x1b[200~${draft}\x1b[201~`;
  await hooks.submit("first", first);
  pty.emitData(offerScreen(workingText));
  await advance(50);
  await live.sendKeys(paste);
  pty.emitData(offerScreen(workingText));
  await advance(50);
  await hooks.stop("first");
  pty.emitData(offerOnScreen);
  await advance(800);
  expect(live.status).toBe("blocked");
  expect(pty.writes).toEqual([paste, esc]);
  pty.emitData(closedOverDraft);
  await advance(200);
  const screen = live.terminal.snapshot().text;
  expect(isClaudeAutoModeOffer(screen)).toBe(false);
  expect(screen).toContain("[Pasted text #1 +3 lines]");
  expect(claudeStagedComposerClearance(() => live.terminal)(screen)).toBe(true);
  expect(prompts).toEqual([first]);
  await live.sendKeys("\r");
  expect(pty.writes).toEqual([paste, esc, "\r"]);
  await hooks.submit("second", draft);
  expect(prompts).toEqual([first, draft]);
});

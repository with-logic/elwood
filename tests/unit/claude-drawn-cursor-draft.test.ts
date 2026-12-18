/**
 * Claude's staged-draft readers accept its drawn input cursor only when blanks alone follow it
 * on the draft row (C-API-76, C-API-31, C-ATTN-09; PRD §5.3, §5.4).
 */
import { expect, test } from "vitest";
import {
  claudeInputStaged,
  claudeStagedComposerClearance,
  createClaudeNativeComposerInput,
} from "../../src/claude/composer/staged-input.ts";
import { claudeScreenFactTable } from "../../src/claude/screen-table.ts";
import { readScreenFacts } from "../../src/core/screen-facts.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import {
  drawnCursor,
  drawnCursorOutput,
  stagedDraftFrame,
} from "../fixtures/claude-drawn-cursor.ts";

const pill = "[Pasted text #1 +40 lines]";
/** Synthetic: the captured one-line draft with a paste pill in place of its text. Claude 2.1.341
 * follows its `❯` with a no-break space. */
function pillFrame() {
  const frame = stagedDraftFrame("one-line");
  return {
    ...frame,
    text: frame.text.replace("❯\u00a0first message", `❯\u00a0${pill}`),
    cursorX: 2 + pill.length,
  };
}

async function paint(output: string, size = stagedDraftFrame("one-line")) {
  const terminal = createHeadlessTerminal({ cols: size.cols, rows: size.rows }, () => undefined);
  await terminal.writeOutput(output);
  return terminal;
}

test.each([
  ["one-line", "the drawn cursor", true, drawnCursor],
  ["three-lines", "the drawn cursor", true, drawnCursor],
  ["one-line", "the drawn cursor before written blanks", true, `${drawnCursor}   `],
  ["one-line", "a plain space", false, " "],
  // Text after the reverse-video cell means it is not the end of the draft.
  ["one-line", "the drawn cursor before text", false, `${drawnCursor}x`],
] as const)("C-API-76 a Claude %s draft at %s is a staged composer: %s", async (name, _label, expected, cursor) => {
  const terminal = await paint(drawnCursorOutput(stagedDraftFrame(name), cursor));
  try {
    expect(terminal.snapshot().cursorX).toBe(stagedDraftFrame(name).cursorX);
    expect(createClaudeNativeComposerInput(terminal).stagedFrame()).toBe(expected);
    expect(claudeStagedComposerClearance(() => terminal)(terminal.snapshot().text)).toBe(expected);
  } finally {
    terminal.dispose();
  }
});

test("C-API-76 a hidden cursor resting on draft text is no Claude input cursor", async () => {
  const frame = { ...stagedDraftFrame("one-line"), cursorX: 5 };
  const terminal = await paint(drawnCursorOutput(frame, ""));
  try {
    expect(terminal.snapshot().lines[frame.cursorY]?.charAt(5)).toBe("s");
    expect(createClaudeNativeComposerInput(terminal).stagedFrame()).toBe(false);
  } finally {
    terminal.dispose();
  }
});

test("C-ATTN-09 a draft at the drawn input cursor during a turn is a target", async () => {
  // Synthetic: the captured one-line draft under Claude's braille working title.
  const terminal = await paint(
    drawnCursorOutput({ ...stagedDraftFrame("one-line"), title: "⠂ Fixture" }),
  );
  try {
    const { text } = terminal.snapshot();
    expect(
      readScreenFacts(claudeScreenFactTable, { text, title: terminal.title }).facts,
    ).toMatchObject({
      working_visible: true,
      blocking_prompt_visible: false,
    });
    expect(createClaudeNativeComposerInput(terminal).stagedFrame()).toBe(true);
    // Recovery and clearance read idle frames only.
    expect(claudeStagedComposerClearance(() => terminal)(text)).toBe(false);
  } finally {
    terminal.dispose();
  }
});

test.each([
  ["the drawn cursor", true, drawnCursor],
  ["a plain space", false, " "],
])("C-API-31 Claude's paste pill at %s is staged input: %s", async (_label, expected, cursor) => {
  const terminal = await paint(drawnCursorOutput(pillFrame(), cursor));
  try {
    expect(terminal.snapshot().text).toContain(`❯\u00a0${pill}`);
    expect(claudeInputStaged(terminal)).toBe(expected);
  } finally {
    terminal.dispose();
  }
});

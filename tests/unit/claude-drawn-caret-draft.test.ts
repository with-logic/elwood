/**
 * Claude's staged-draft readers accept its drawn caret only as the last painted cell of the
 * draft row (C-API-76, C-API-31, C-ATTN-09; PRD §5.3, §5.4).
 */
import { expect, test } from "vitest";
import {
  claudeInputStaged,
  claudeStagedComposerClearance,
  createClaudeNativeComposerInput,
} from "../../src/claude/composer/staged-input.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import {
  drawnCaret,
  drawnCaretOutput,
  type StagedDraftCapture,
  stagedDraftFrame,
} from "../fixtures/claude-drawn-caret.ts";

const pill = "[Pasted text #1 +3 lines]";
/** The captured one-line draft with Claude's paste pill in place of its text. Claude 2.1.341
 * follows its `❯` with a no-break space. */
function pillFrame() {
  const frame = stagedDraftFrame("one-line");
  return {
    ...frame,
    text: frame.text.replace("❯\u00a0first message", `❯\u00a0${pill}`),
    cursorX: 2 + pill.length,
  };
}

async function paint(output: string) {
  const { cols, rows } = stagedDraftFrame("one-line");
  const terminal = createHeadlessTerminal({ cols, rows }, () => undefined);
  await terminal.writeOutput(output);
  return terminal;
}

test.each([
  ["one-line", "the drawn caret", true, drawnCaret],
  ["three-lines", "the drawn caret", true, drawnCaret],
  ["one-line", "a plain space", false, " "],
  // Text after the reverse-video cell means it is not the end of the draft.
  ["one-line", "the drawn caret before text", false, `${drawnCaret}x`],
] as const)("C-API-76 a Claude %s draft at %s is a staged composer: %s", async (name, _label, expected, caret) => {
  const terminal = await paint(
    drawnCaretOutput(stagedDraftFrame(name as StagedDraftCapture), caret),
  );
  try {
    expect(terminal.snapshot().cursorX).toBe(stagedDraftFrame(name).cursorX);
    expect(createClaudeNativeComposerInput(terminal).stagedFrame()).toBe(expected);
    expect(claudeStagedComposerClearance(() => terminal)(terminal.snapshot().text)).toBe(expected);
  } finally {
    terminal.dispose();
  }
});

test("C-API-76 a hidden cursor resting on draft text is no Claude caret", async () => {
  const frame = { ...stagedDraftFrame("one-line"), cursorX: 5 };
  const terminal = await paint(drawnCaretOutput(frame, ""));
  try {
    expect(terminal.snapshot().lines[frame.cursorY]?.charAt(5)).toBe("s");
    expect(createClaudeNativeComposerInput(terminal).stagedFrame()).toBe(false);
  } finally {
    terminal.dispose();
  }
});

test.each([
  ["the drawn caret", true, drawnCaret],
  ["a plain space", false, " "],
])("C-API-31 Claude's paste pill at %s is staged input: %s", async (_label, expected, caret) => {
  const terminal = await paint(drawnCaretOutput(pillFrame(), caret));
  try {
    expect(terminal.snapshot().text).toContain(`❯\u00a0${pill}`);
    expect(claudeInputStaged(terminal)).toBe(expected);
  } finally {
    terminal.dispose();
  }
});

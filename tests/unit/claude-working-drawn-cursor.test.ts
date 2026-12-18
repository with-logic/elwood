/**
 * Claude 2.1.341's composer while a turn runs, at its drawn input cursor: empty over the working
 * footer that ends in `← for agents`, holding the queued-messages placeholder, or holding a
 * draft over the plain mode footer (C-API-71, C-API-76; PRD §5.4).
 */
import { expect, test } from "vitest";
import {
  claudeEmptyInputFrame,
  claudeWorkingEmptyInputFrame,
} from "../../src/claude/composer/empty-input.ts";
import { createClaudeNativeComposerInput } from "../../src/claude/composer/staged-input.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import {
  type DrawnWorkingComposerCapture,
  drawnCursor,
  drawnCursorOutput,
  drawnPlaceholderCursor,
  drawnWorkingComposerFrame,
} from "../fixtures/claude-drawn-cursor.ts";

const cursorFor = (name: DrawnWorkingComposerCapture) =>
  name === "queued-messages" ? drawnPlaceholderCursor : drawnCursor;
const placeholder = "Press up to edit queued messages";

/**
 * The working reader, the idle reader and the staged reader on the capture, repainted with
 * `cursor` and with the composer row (offset 0) or the footer (offset 2) replaced.
 */
async function observe(
  name: DrawnWorkingComposerCapture,
  {
    cursor = cursorFor(name),
    offset = 0,
    row,
  }: { cursor?: string; offset?: number; row?: string } = {},
) {
  const frame = drawnWorkingComposerFrame(name);
  const rows = frame.text.split("\n");
  if (row !== undefined) rows[frame.cursorY + offset] = row;
  const terminal = createHeadlessTerminal({ cols: frame.cols, rows: frame.rows }, () => {});
  try {
    await terminal.writeOutput(drawnCursorOutput({ ...frame, text: rows.join("\n") }, cursor));
    return [
      claudeWorkingEmptyInputFrame(terminal) !== undefined,
      claudeEmptyInputFrame(terminal) !== undefined,
      createClaudeNativeComposerInput(terminal).stagedFrame(),
    ];
  } finally {
    terminal.dispose();
  }
}

test.each([
  "working-empty",
  "queued-messages",
] as const)("C-API-71 Claude 2.1.341's captured %s composer at the drawn input cursor is working empty input", async (name) => {
  expect(await observe(name)).toEqual([true, false, false]);
});

test.each([
  "one-line",
  "wrapped",
] as const)("C-API-76 a Claude 2.1.341 %s draft typed during a turn is staged over the plain mode footer", async (name) => {
  expect(drawnWorkingComposerFrame(name).text).not.toContain("esc to interrupt");
  expect(await observe(name)).toEqual([false, false, true]);
});

test.each([
  ["an unpainted placeholder letter", { cursor: "P" }],
  ["a drawn space before a shifted placeholder", { cursor: drawnCursor, row: `❯  ${placeholder}` }],
  ["a longer placeholder", { row: `❯ ${placeholder} now` }],
  [
    "an unknown working footer",
    { offset: 2, row: "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · more" },
  ],
] as const)("C-API-71 a 2.1.341 queued-messages composer with %s is not empty input", async (_label, change) => {
  expect(await observe("queued-messages", change)).toEqual([false, false, false]);
});

test("C-API-71 the 2.1.341 empty working composer over an unknown footer is not empty input", async () => {
  const footer = "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · ← for agents · more";
  expect(await observe("working-empty", { offset: 2, row: footer })).toEqual([false, false, false]);
});

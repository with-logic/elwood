/**
 * Native dialog footers are matched in any letter case (PRD §5.4, C-TRUST-03): the shared
 * comparison, Codex's hook review confirming a folder answer, and Claude's and Codex's question
 * footers drawn in another case than the one Elwood names. The 2.1.341 trust captures are
 * checked where each prompt's other tests live (MCP server prompt, workspace discovery, session
 * listing and answering, Codex workspace target).
 */
import { expect, test } from "vitest";
import { claudeQuestionFooterEnd } from "../../src/claude/questions/footer.ts";
import { questionFooter } from "../../src/codex/questions/chrome.ts";
import { workspaceTrustCompletion } from "../../src/codex/workspace-trust/answer-layout.ts";
import { matchesFooter } from "../../src/core/footer-text.ts";
import type { TerminalSnapshot } from "../../src/terminal/snapshot.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";

test.each([
  ["  enter to confirm · esc to cancel ", "Enter to confirm · Esc to cancel", true],
  ["ENTER TO CONFIRM · ESC TO CANCEL", "Enter to confirm · Esc to cancel", true],
  ["enter to confirm · esc to reject", "Enter to confirm · Esc to cancel", false],
  ["enter to confirm", "Enter to confirm · Esc to cancel", false],
  [undefined, "Enter to confirm", false],
])("C-TRUST-03 row %j matches the footer %j: %s", (row, footer, expected) => {
  expect(matchesFooter(row, footer)).toBe(expected);
});

const hooks = capturedFrame("codex-0.154.0/hooks");
const hookFooter = "Press enter to confirm or esc to go back";
test.each([
  hookFooter,
  "Press Enter to confirm or Esc to go back",
])("C-TRUST-03 a Codex hook review after a folder answer confirms it with its footer %j", (footer) => {
  const text = hooks.replace(hookFooter, footer);
  expect(text).toContain(footer);
  const lines = text.split("\n");
  const frame: TerminalSnapshot = {
    cols: 80,
    rows: lines.length,
    cursorX: 0,
    cursorY: 0,
    lines,
    text,
  };
  expect(workspaceTrustCompletion(frame, () => false)).toBe("affirmative");
});

test.each([
  ["one row", ["enter to select · ↑/↓ to navigate · esc to cancel"], 0],
  ["one row in upper case", ["ENTER TO SELECT · ↑/↓ TO NAVIGATE · ESC TO CANCEL"], 0],
  [
    "three rows",
    ["copy", "enter to select · ↑/↓ to navigate ·", "ctrl+g to edit in Nvim ·", "esc to cancel"],
    3,
  ],
])("C-TRUST-03 C-QUESTION-03 Claude's question footer in another case is read over %s", (_, lines, end) => {
  expect(claudeQuestionFooterEnd(lines)).toBe(end);
});

test.each([
  [
    "withNavigation",
    "Tab to add notes | Enter to submit all | ←/→ to navigate questions | Esc to interrupt",
  ],
  ["withoutNavigation", "Tab to add notes | Enter to submit answer | Esc to interrupt"],
  ["notes", "Tab or Esc to clear notes | Enter to submit answer"],
  ["queued", "Enter submit   ⌃] skip   ⇧→ main prompt"],
])("C-TRUST-03 C-QUESTION-04 Codex's %s question footer is read in another case", (kind, footer) => {
  expect(questionFooter(["", footer], 1)).toEqual({ kind, firstRow: 1 });
});

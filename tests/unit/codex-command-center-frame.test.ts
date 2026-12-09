/**
 * Codex's destination matcher verifies the picker structure across keymaps, and every layout
 * real Codex 0.174.0 and 0.175.0 drew after Back or a raw Esc on Folder access (C-ATTN-07).
 */
import { expect, test } from "vitest";
import { isCodexAgentCommandCenter } from "../../src/codex/workspace-trust/command-center-frame.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";

const cols = 100;
const title = "  Agent command center  Group: Status";
const tabs = "   All 10   Needs you 2   Working 3   Ready 4   Inactive 1";
const divider = `  ${"─".repeat(cols - 4)}`;

function matches(lines: readonly string[], width = cols): boolean {
  return isCodexAgentCommandCenter({
    cols: width,
    rows: lines.length,
    cursorX: 0,
    cursorY: 0,
    lines,
    text: lines.join("\n"),
  });
}

test("C-ATTN-07 a command center with unavailable shortcut hints still has native chrome", () => {
  expect(matches([title, tabs, divider, "", "  Error loading tasks"])).toBe(true);
});

test.each([
  ["missing rows", []],
  ["quoted title", [`assistant: ${title}`, tabs, divider]],
  ["missing counts", [title, "", divider]],
  ["incomplete divider", [title, tabs, divider.slice(0, -1)]],
  ["different divider", [title, tabs, divider.replaceAll("─", "-")]],
])("C-ATTN-07 a command center requires its complete native header (%s)", (_name, lines) => {
  expect(matches(lines)).toBe(false);
});

/** Each capture's fixture path, and the terminal width Codex drew it at. */
const captures = [
  ["codex-0.175.0/trust/command-center-w100", 100],
  ["codex-0.175.0/trust/command-center-model-w100", 100],
  ["codex-0.175.0/trust/command-center-esc-w100", 100],
  ["codex-0.174.0/trust/command-center-w100", 100],
  ["codex-0.175.0/trust/command-center-status-w70", 70],
  ["codex-0.175.0/trust/command-center-directory-w40", 40],
] as const;
const rows = (path: string) => capturedFrame(path).trimEnd().split("\n");

test.each(
  captures,
)("C-ATTN-07 real Codex's command center %s is the native picker", (path, width) => {
  expect(matches(rows(path), width)).toBe(true);
});

test("C-ATTN-07 a split view's divider is measured against its pane, not the terminal", () => {
  expect(matches(rows("codex-0.175.0/trust/command-center-w100"), 189)).toBe(true);
});

const [splitTitle = "", splitTabs = "", splitDivider = "", ...splitRest] = rows(
  "codex-0.175.0/trust/command-center-w100",
);
test.each([
  ["pane border out of line", [splitTitle, ` ${splitTabs}`, splitDivider]],
  ["pane divider stopping short", [splitTitle, splitTabs, splitDivider.replace("─  │", "   │")]],
  [
    "pane border missing from the filter row",
    [splitTitle, splitTabs.replace("│", " "), splitDivider],
  ],
  [
    "pane border missing from the divider row",
    [splitTitle, splitTabs, splitDivider.replace("│", " ")],
  ],
  ["full-width view at another width", rows("codex-0.175.0/trust/command-center-status-w70")],
])("C-ATTN-07 a command center requires its complete header for its width (%s)", (_name, lines) => {
  expect(matches([...lines, ...splitRest], 100)).toBe(false);
});

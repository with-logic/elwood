/**
 * Native dialog footers are matched in any letter case (PRD §5.4, C-TRUST-03): Claude Code
 * 2.1.341's lower-case workspace and MCP server prompts, captured from the real CLI
 * (`tests/fixtures/claude-2.1.341/trust/`), and the footers of Claude's and Codex's other trust
 * prompts and question dialogs drawn in another case than the one Elwood names.
 */
import { realpathSync } from "node:fs";
import { expect, test } from "vitest";
import { claudeQuestionFooterEnd } from "../../src/claude/questions/footer.ts";
import { claudeTrustClearance } from "../../src/claude/screen-table.ts";
import { completeBypassPrompt } from "../../src/claude/workspace-trust/answer.ts";
import { createClaudeWorkspaceTrustMenuMatcher } from "../../src/claude/workspace-trust/menu.ts";
import { questionFooter } from "../../src/codex/questions/chrome.ts";
import { workspaceTrustCompletion } from "../../src/codex/workspace-trust/answer-layout.ts";
import { createCodexWorkspaceTrustMatcher } from "../../src/codex/workspace-trust/target.ts";
import { isFooterRow } from "../../src/core/footer-text.ts";
import { trustView } from "../../src/core/trust/view.ts";
import { settledLiveSnapshot } from "../../src/terminal/cursor.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import type { TerminalSnapshot } from "../../src/terminal/snapshot.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { tempDir } from "../helpers/tmp.ts";

const snapshot = (text: string): TerminalSnapshot => {
  const lines = text.split("\n");
  return { cols: 200, rows: lines.length, cursorX: 0, cursorY: 0, lines, text };
};

test.each([
  ["  enter to confirm · esc to cancel ", "Enter to confirm · Esc to cancel", true],
  ["ENTER TO CONFIRM · ESC TO CANCEL", "Enter to confirm · Esc to cancel", true],
  ["enter to confirm · esc to reject", "Enter to confirm · Esc to cancel", false],
  ["enter to confirm", "Enter to confirm · Esc to cancel", false],
  [undefined, "Enter to confirm", false],
])("C-TRUST-03 row %j is the footer %j: %s", (row, footer, expected) => {
  expect(isFooterRow(row, footer)).toBe(expected);
});

test("C-TRUST-03 C-CLAUDE-28 Claude 2.1.341's lower-case MCP server prompt is the allowlisted gate", () => {
  const frame = capturedFrame("claude-2.1.341/trust/mcp-server-189");
  expect(frame).toContain("enter to confirm · esc to reject");
  expect(trustView(frame, "claude", claudeTrustClearance)).toMatchObject({
    kind: "candidate",
    valid: true,
    spec: { id: "mcp_trust" },
    dialog: { gateFooter: "Enter to confirm · Esc to reject" },
    option: { label: "Use this MCP server" },
  });
});

test("C-TRUST-03 C-ATTN-07 Claude 2.1.341's lower-case workspace prompt is a workspace menu", async () => {
  const cwd = realpathSync(tempDir());
  const terminal = createHeadlessTerminal({ cols: 189, rows: 32 }, () => undefined);
  const match = createClaudeWorkspaceTrustMenuMatcher({
    physicalLaunchPath: cwd,
    targetPath: cwd,
    targetScope: "folder",
  });
  try {
    const screen = capturedFrame("claude-2.1.341/trust/workspace-permissions-189");
    expect(screen).toContain("enter to confirm · esc to cancel");
    await terminal.writeOutput(`\x1b[2J\x1b[H${tty(screen.replace("/tmp/elwood-project", cwd))}`);
    const frame = settledLiveSnapshot(terminal);
    if (!frame) throw new Error("Expected a settled xterm frame.");
    expect(match(terminal, frame)?.dialog.options.map(({ label }) => label)).toEqual([
      "No, exit",
      "Yes, I trust this folder",
    ]);
  } finally {
    terminal.dispose();
  }
});

const bypass = capturedFrame("claude-2.1.310/bypass-permissions-200");
test.each([
  ["as 2.1.310 draws it", bypass],
  [
    "in lower case",
    bypass.replace("Enter to confirm · Esc to cancel", "enter to confirm · esc to cancel"),
  ],
])("C-TRUST-03 C-CLAUDE-21 Claude's bypass-permissions prompt is whole with its footer %s", (_, text) => {
  expect(completeBypassPrompt(snapshot(text))).toBe(true);
});

const legacyWorkspace = "/private/tmp/elwood-native-codex-CAPTURE/project";
test.each([
  ["as 0.154.0 draws it", "Press enter to continue"],
  ["in another case", "Press Enter to continue"],
])("C-TRUST-03 C-CODEX-15 Codex's legacy directory prompt names its folder with its footer %s", (_, footer) => {
  const match = createCodexWorkspaceTrustMatcher({
    launchDirectoryPaths: [legacyWorkspace],
    targets: [
      {
        target: { targetPath: legacyWorkspace, targetScope: "folder" },
        requiresRepositoryNote: false,
      },
    ],
  });
  const text = capturedFrame("codex-0.154.0/directory").replace("Press enter to continue", footer);
  expect(match({ lines: text.split("\n") }, () => true)?.target).toEqual({
    targetPath: legacyWorkspace,
    targetScope: "folder",
  });
});

const hooks = capturedFrame("codex-0.154.0/hooks");
test.each([
  ["as 0.154.0 draws it", hooks],
  [
    "in another case",
    hooks.replace(
      "Press enter to confirm or esc to go back",
      "Press Enter to confirm or Esc to go back",
    ),
  ],
])("C-TRUST-03 a Codex hook review after a folder answer confirms it with its footer %s", (_, text) => {
  expect(workspaceTrustCompletion(snapshot(text), () => false)).toBe("affirmative");
});

test.each([
  ["one row", ["enter to select · ↑/↓ to navigate · esc to cancel"], 0],
  [
    "three rows",
    ["copy", "enter to select · ↑/↓ to navigate ·", "ctrl+g to edit in Nvim ·", "esc to cancel"],
    3,
  ],
])("C-TRUST-03 C-QUESTION-03 Claude's question footer in lower case is read over %s", (_, lines, end) => {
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

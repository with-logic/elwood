/**
 * Claude's startup denylist (PRD §5.4, C-ATTN-14, `docs/cli-behavior.md`): on Claude's first
 * launch (C-E2E-30) the text-style picker, where Enter saves a theme to the user's Claude
 * configuration, and the terminal-setup offer, where Enter edits the user's own terminal
 * configuration; the trust question, where Enter trusts the folder or quits; the project MCP
 * server prompt and checklist, where Enter decides which of the project's servers run; and the
 * API key question, login method choice, and authorization-code entry (C-ATTN-06).
 */
import { createStartupDenylistMatcher } from "../../runtime/readiness/startup-denylist.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { softWrappedLiveText } from "../../terminal/snapshot.ts";

/** These screens also cause startup activity to omit screen text (C-ATTN-06). */
const claudeCredentialPhrases = [
  "Do you want to use this API key\\?",
  "Select login method:",
  "Paste code here if prompted",
];
const matchesCredentialLabel = createStartupDenylistMatcher(claudeCredentialPhrases);

/** Match a completed credential frame. Supply its viewport to recover soft-wrapped labels. */
export function matchesClaudeCredentialScreen(frame: string, terminal?: ElwoodTerminal): boolean {
  return (
    matchesCredentialLabel(frame) ||
    (terminal !== undefined && matchesCredentialLabel(softWrappedLiveText(terminal.xterm)))
  );
}

export const matchesClaudeStartupDenylist = createStartupDenylistMatcher([
  "Choose the text style",
  "Use Claude Code's terminal setup\\?",
  "Yes, I trust this folder",
  "New MCP servers? found in this project",
  ...claudeCredentialPhrases,
]);

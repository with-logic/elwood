/**
 * Claude's startup denylist (PRD §5.4, C-ATTN-14, `docs/cli-behavior.md`): on Claude's first
 * launch (C-E2E-30) the text-style picker, where Enter saves a theme to the user's Claude
 * configuration, and the terminal-setup offer, where Enter edits the user's own terminal
 * configuration; the trust question, where Enter trusts the folder or quits; the project MCP
 * server prompt and checklist, where Enter decides which of the project's servers run; and the
 * API key question and login method choice, where Enter picks the credential Claude uses
 * (2.1.339 captures in `tests/fixtures/claude-2.1.339/startup/`). The last two also mark the
 * screens after which no startup report carries a screen (C-ATTN-06).
 */
import { createStartupDenylistMatcher } from "../../runtime/readiness/startup-denylist.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { softWrappedLiveText } from "../../terminal/snapshot.ts";

/**
 * The API key question and login method choice, whose screen text startup activity never
 * carries, as either can show a credential (C-ATTN-06).
 */
const claudeSignInPhrases = ["Do you want to use this API key\\?", "Select login method:"];
const matchesCredentialLabel = createStartupDenylistMatcher([
  ...claudeSignInPhrases,
  "Paste code here if prompted",
]);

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
  ...claudeSignInPhrases,
]);

/** Startup holds and credential report redaction (C-ATTN-06, C-ATTN-14). */
export const claudeStartupDenylistMatchers = {
  matchesStartupDenylist: matchesClaudeStartupDenylist,
  signInScreen: matchesClaudeCredentialScreen,
} as const;

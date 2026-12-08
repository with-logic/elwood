/**
 * Claude's startup refusal list (PRD §5.4, C-ATTN-14, `docs/cli-behavior.md`): on Claude 2.1.332's
 * first launch (C-E2E-30) the text-style picker, where Enter saves a theme to the user's Claude
 * configuration, and the terminal-setup offer, where Enter edits the user's own terminal
 * configuration; the trust question, where Enter trusts the folder or quits; the project MCP
 * server prompt and checklist, where Enter decides which of the project's servers run; and the
 * API key question and login method choice, where Enter picks the credential Claude uses
 * (2.1.339 captures in `tests/fixtures/claude-2.1.339/startup/`).
 */
import { createStartupRefusal } from "../../runtime/readiness/startup-refusal.ts";

const phrases = new RegExp(
  [
    "Choose the text style",
    "Use Claude Code's terminal setup\\?",
    "Yes, I trust this folder",
    "[Nn]ew MCP servers? found in this project",
    "Do you want to use this API key\\?",
    "Select login method:",
  ].join("|"),
);
/** The first row of a transcript cell: a reply (`⏺`, `●`) or the prompt history (`> `). */
const transcriptCell = /^\s*[⏺●] |^> \S/;

/** Rows of Claude's transcript cells, each with its indented continuation, are blanked. */
export const claudeRefusedStartupScreen = createStartupRefusal(phrases, (rows) => {
  let quoted = false;
  return rows.map((row) => {
    quoted = transcriptCell.test(row) || (quoted && /^ {2,}\S/.test(row));
    return quoted ? "" : row;
  });
});

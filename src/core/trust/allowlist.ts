/**
 * The allowlisted startup trust prompts and the affirmative option each one
 * accepts, kept apart from the matching logic in `prompts.ts` so the wording
 * table can grow without crowding it.
 * Implements PRD §5.1/§5.4/§5.5 (C-CLAUDE-10, C-CLAUDE-14, C-CLAUDE-21, C-CLAUDE-28, C-CODEX-15).
 */

import {
  claudeCompactWorkspaceCopy,
  claudePermissionsCloseIsNative,
  claudeWorkspaceDescription,
} from "./copy/claude-workspace.ts";
import {
  claudeBypassDescription,
  claudeMcpDescription,
  codexFolderAccessDescription,
  codexHooksDescription,
  codexWorkspaceDescription,
  noTrustDescription,
} from "./copy/index.ts";
import {
  claudeBypassOptions,
  claudeExtensionOptions,
  claudeMcpAccept,
  claudeMcpFooter,
  claudeMcpOptions,
  claudeWorkspaceOptions,
  codexFolderAccessAccept,
  codexFolderAccessBackFooters,
  codexFolderAccessOptions,
  codexHooksFooter,
  codexHooksOptions,
  codexWorkspaceOptions,
} from "./options.ts";
import type { TrustPromptSpec } from "./prompts.ts";

export const codexFolderAccessHeader = /^Trust this folder\?(?:\s|$)/;

// Affirmative option shapes. Each rejects decline words so "No, ..." never
// matches. Prompts with a SPECIFIC affirmative (MCP, hook trust, bypass
// acceptance) get their own matcher so a nearby dialog's generic "Yes" cannot
// be selected for them.
const notDecline = "(?!.*\\b(no|without|not|quit|cancel|deny|don't)\\b)";
const yesOption = new RegExp(`^${notDecline}.*\\b(yes|trust|continue|proceed)\\b`, "i");
const trustHooksOption = new RegExp(`^${notDecline}.*\\btrust\\b.*\\b(hooks?|all)\\b`, "i");
const acceptOption = new RegExp(`^${notDecline}.*\\byes\\b.*\\baccept\\b`, "i");

/**
 * The allowlist. Claude folder captures: 2.1.206/2.1.252; bypass copy: 2.1.268.
 * Codex directory/hooks: native 0.154.0 PTY captures (docs/cli-behavior.md).
 * `workspace`/`directory` trust are the folder-trust gates; `skill`, `plugin`,
 * and `mcp` cover the CLI's first-run trust prompts for loading third-party
 * skills, plugins, and MCP servers under a full-trust launch.
 */
// Each `headerPattern` matches the prompt's QUESTION/HEADER wording — never a
// phrase that lives only in an affirmative option — so recognition anchors on a
// standalone header inside the active dialog; option and transcript wording
// cannot supply authority to another dialog (PRD §5.4).
const claudeFolderQuestion = "Do you trust this folder?";
export const claudeCompactWorkspaceHeading = "Trust this folder?";
export function isClaudeCompactWorkspaceHeading(row: string | undefined): boolean {
  return (
    row?.trim().replace(/\s+/g, " ").toLowerCase() === claudeCompactWorkspaceHeading.toLowerCase()
  );
}
const claudeProjectQuestion = "Is this a project you created or one you trust?";
const claudeSafetyPrefix = "Quick safety check:";
const claudeWorkspaceQuestion = new RegExp(
  `^(?:${RegExp.escape(claudeFolderQuestion)}|${RegExp.escape(claudeCompactWorkspaceHeading)}|(?:${RegExp.escape(claudeSafetyPrefix)}\\s*)?${RegExp.escape(claudeProjectQuestion)})(?:\\s|$)`,
  "i",
);
const claudeSafetyPrefixPattern = new RegExp(`^${RegExp.escape(claudeSafetyPrefix)}\\s*`, "i");
const claudeQuestionHeadings = [
  claudeFolderQuestion,
  claudeCompactWorkspaceHeading,
  claudeProjectQuestion,
  `${claudeSafetyPrefix} ${claudeProjectQuestion}`,
].map((heading) => heading.toLowerCase());

/** Recognize native question paint before its complete anchored header is present. */
export function isClaudeWorkspaceQuestionPrefix(text: string): boolean {
  const prefix = text.replace(claudeSafetyPrefixPattern, `${claudeSafetyPrefix} `).toLowerCase();
  return prefix.length > 0 && claudeQuestionHeadings.some((heading) => heading.startsWith(prefix));
}

export const trustPromptAllowlist = [
  {
    // Header renders as "Do you trust this folder?" or "Quick safety check: Is
    // this a project you created or one you trust?" (claude 2.1.205/2.1.206).
    id: "workspace_trust",
    agent: "claude",
    headerPattern: claudeWorkspaceQuestion,
    descriptionPattern: claudeWorkspaceDescription,
    optionPattern: claudeWorkspaceOptions,
    accept: yesOption,
    answerPolicy: "autotrust",
    nativeRows: (rows: readonly string[]) => {
      const text = rows.join(" ").trim().replace(/\s+/g, " ").toLowerCase();
      const compact = text.startsWith(claudeCompactWorkspaceHeading.toLowerCase());
      return compact
        ? isClaudeCompactWorkspaceHeading(rows[0]) && claudeCompactWorkspaceCopy(rows)
        : !claudeCompactWorkspaceCopy(rows) && claudePermissionsCloseIsNative(rows);
    },
  },
  {
    id: "skill_trust",
    agent: "claude",
    headerPattern:
      /^(?:do you (?:want to )?(?:trust|load) (?:this|the) skill|load this skill)\?(?:\s|$)/i,
    descriptionPattern: noTrustDescription,
    optionPattern: claudeExtensionOptions,
    accept: yesOption,
    answerPolicy: "autotrust",
  },
  {
    id: "plugin_trust",
    agent: "claude",
    headerPattern: /^(?:do you (?:want to )?trust (?:this|the) plugin|trust the plugin)\?(?:\s|$)/i,
    descriptionPattern: noTrustDescription,
    optionPattern: claudeExtensionOptions,
    accept: yesOption,
    answerPolicy: "autotrust",
  },
  {
    // Header "New MCP server found in this project: <name>", then its native body; the
    // affirmative option is "Use this MCP server" (no yes/trust/continue word), needing a
    // per-prompt accept — the generic yes-matcher would leave it wedged. Its footer says
    // "Esc to reject" and ends no other dialog.
    id: "mcp_trust",
    agent: "claude",
    headerPattern:
      /^(?:New MCP server found in this project(?:: [\w.:-]+)?|do you trust (?:this|the) MCP server\?)(?:\s|$)/i,
    descriptionPattern: claudeMcpDescription,
    optionPattern: claudeMcpOptions,
    accept: claudeMcpAccept,
    answerPolicy: "autotrust",
    footers: [claudeMcpFooter],
  },
  {
    // Claude's one-time bypassPermissions disclaimer: "WARNING: Claude Code
    // running in Bypass Permissions mode", "Yes, I accept" / "No, exit"
    // (C-CLAUDE-21). "running in" keeps the live footer from matching.
    id: "bypass_permissions",
    agent: "claude",
    headerPattern: /^(?:WARNING:\s*)?Claude Code running in Bypass Permissions mode(?:\s|$)/i,
    descriptionPattern: claudeBypassDescription,
    optionPattern: claudeBypassOptions,
    accept: acceptOption,
    answerPolicy: "autotrust",
  },
  {
    // Codex's directory-trust gate keeps the stable `workspace_trust` label
    // (PRD §5.4) even though its wording differs from Claude's.
    id: "workspace_trust",
    agent: "codex",
    headerPattern: /^Do you trust the contents of this directory\?(?:\s|$)/i,
    descriptionPattern: codexWorkspaceDescription,
    optionPattern: codexWorkspaceOptions,
    accept: yesOption,
    answerPolicy: "autotrust",
  },
  {
    // Codex 0.156.1's Folder access dialog keeps the existing workspace policy/label.
    // Codex 0.164 ends it in its own footer when hook trust is not bypassed.
    id: "workspace_trust",
    agent: "codex",
    headerPattern: codexFolderAccessHeader,
    descriptionPattern: codexFolderAccessDescription,
    optionPattern: codexFolderAccessOptions,
    accept: codexFolderAccessAccept,
    answerPolicy: "autotrust",
    // Codex 0.174 and later add `⌃c quit` to it (C-TRUST-02).
    footers: codexFolderAccessBackFooters,
  },
  // Codex trusts every configured hook, including third-party hooks, because the
  // bridge requires hook trust. This is session-wide and independent of autotrust.
  {
    id: "hook_trust",
    agent: "codex",
    headerPattern: /^Hooks need review(?:\s|$)/i,
    descriptionPattern: codexHooksDescription,
    optionPattern: codexHooksOptions,
    // Specific to hook trust's own option ("Trust all and continue"), never a
    // generic "Yes" that could belong to a different dialog in the same frame.
    accept: trustHooksOption,
    answerPolicy: "always",
    footers: [codexHooksFooter],
  },
] as const satisfies readonly TrustPromptSpec[];

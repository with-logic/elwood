/** Match Claude's native workspace trust disclosure to a checked launch (C-ATTN-07, C-CLAUDE-26). */
import type { WorkspaceTrustFacts } from "../../core/dialogs/types.ts";
import { workspaceTrustMenuIdentity } from "../../core/dialogs/workspace-trust-request.ts";
import { matchesFooter } from "../../core/footer-text.ts";
import type { SelectableOption } from "../../core/terminal-options.ts";
import {
  isClaudeCompactWorkspaceHeading,
  isClaudeWorkspaceQuestionPrefix,
} from "../../core/trust/allowlist.ts";
import { claudeWorkspaceDisclosesHooks } from "../../core/trust/copy/claude-workspace.ts";
import { type TrustCandidate, trustView } from "../../core/trust/view.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { verifyCompactPath, verifyPrelude } from "./path-layout.ts";
import type { ClaudeLaunchTrustEvidence } from "./target.ts";

export const disclosedWorkspacePath = Symbol("Claude workspace path before its question");
export type WorkspacePreludeEvidence = string | typeof disclosedWorkspacePath;
export const claudeTrustExitLabel = "No, exit";
export const claudeTrustFooter = "Enter to confirm · Esc to cancel";

type WorkspaceTrustDialog = TrustCandidate["dialog"] & {
  readonly options: readonly [SelectableOption, SelectableOption];
};
type MatchedWorkspaceTrustMenu = {
  readonly promptHeaderKey: string;
  readonly target: Pick<ClaudeLaunchTrustEvidence["scope"], "targetPath" | "targetScope">;
  readonly facts: WorkspaceTrustFacts<"claude">;
  readonly dialog: WorkspaceTrustDialog;
};

export type WorkspaceTrustFrame = {
  readonly frame: TerminalSnapshot;
  readonly menu: MatchedWorkspaceTrustMenu;
  readonly identity: string;
  readonly revalidateLaunchEvidence: ClaudeLaunchTrustEvidence["isCurrent"];
};

export function createClaudeWorkspaceTrustFrameMatcher(evidence: ClaudeLaunchTrustEvidence) {
  const match = createClaudeWorkspaceTrustMenuMatcher(evidence.scope);
  return (terminal: ElwoodTerminal, frame: TerminalSnapshot): WorkspaceTrustFrame | undefined => {
    const menu = match(terminal, frame);
    if (!menu) return undefined;
    const identity = workspaceTrustMenuIdentity(menu);
    return { frame, menu, identity, revalidateLaunchEvidence: evidence.isCurrent };
  };
}

export function createClaudeWorkspaceTrustMenuMatcher(scope: ClaudeLaunchTrustEvidence["scope"]) {
  return (
    terminal: ElwoodTerminal,
    frame: TerminalSnapshot,
  ): MatchedWorkspaceTrustMenu | undefined => {
    const candidate = workspaceTrustCandidate(scope, terminal, frame);
    if (!(candidate?.valid && hasWorkspaceMenu(frame, candidate))) return undefined;
    const { targetPath, targetScope } = scope;
    return {
      promptHeaderKey: candidate.key,
      target: { targetPath, targetScope },
      // The copy is verified by now, so the hooks rows can only be the native pair (§5.4).
      facts: {
        agent: "claude",
        disclosesHooks: claudeWorkspaceDisclosesHooks(candidate.dialog.header),
      },
      dialog: candidate.dialog,
    };
  };
}

/** Partial native prelude can revoke writer authority before choices finish painting. */
export function readWorkspaceTrustPrelude(
  scope: ClaudeLaunchTrustEvidence["scope"],
  terminal: ElwoodTerminal,
  frame: TerminalSnapshot,
): WorkspacePreludeEvidence | undefined {
  const candidate = workspaceTrustCandidate(scope, terminal, frame);
  if (candidate) return candidate.key;
  // The exact path can settle before its question. This is revocation only.
  const lastRow = frame.lines.findLastIndex((row) => row.trim() !== "");
  const trailingText = frame.lines[lastRow]?.trim() ?? "";
  const endRow = isClaudeWorkspaceQuestionPrefix(trailingText) ? lastRow : lastRow + 1;
  return verifyPrelude(scope, terminal, frame, endRow) ? disclosedWorkspacePath : undefined;
}

function workspaceTrustCandidate(
  scope: ClaudeLaunchTrustEvidence["scope"],
  terminal: ElwoodTerminal,
  frame: TerminalSnapshot,
): TrustCandidate | undefined {
  const candidate = trustView(frame.text, "claude", () => false);
  if (candidate.kind !== "candidate" || candidate.spec.id !== "workspace_trust") return undefined;
  const row = candidate.headerRow;
  const matches = isClaudeCompactWorkspaceHeading(frame.lines[row])
    ? verifyCompactPath(scope, terminal, frame, row, row + candidate.dialog.rows.length)
    : verifyPrelude(scope, terminal, frame, row);
  return matches ? candidate : undefined;
}

function hasWorkspaceMenu(
  frame: TerminalSnapshot,
  candidate: TrustCandidate,
): candidate is TrustCandidate & { readonly dialog: WorkspaceTrustDialog } {
  const choices = candidate.dialog.options;
  if (choices.length !== 2) return false;
  const [first, second] = [choices[0]!, choices[1]!];
  const labels = [first.label, second.label];
  return (
    labels.includes(claudeTrustExitLabel) &&
    labels.includes("Yes, I trust this folder") &&
    hasWorkspaceOptionLayout(first, second) &&
    matchesFooter(
      frame.lines.findLast((line) => line.trim().length > 0),
      claudeTrustFooter,
    )
  );
}

function hasWorkspaceOptionLayout(first: SelectableOption, second: SelectableOption): boolean {
  if (first.style === "cursor") return second.style === "cursor";
  return (
    second.style === "numbered" &&
    first.number === "1" &&
    second.number === "2" &&
    first.selected !== second.selected
  );
}

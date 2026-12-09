/** Match a Codex trust layout to captured launch evidence at an exact native frame (C-ATTN-07). */
import { workspaceTrustMenuIdentity } from "../../core/dialogs/workspace-trust-request.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { hasUnwrappedRowEndPadding } from "../../terminal/snapshot.ts";
import { hasCompleteWorkspaceDisclosure, type RowFits } from "./disclosure.ts";
import type { CodexLaunchTrustEvidence } from "./launch-evidence.ts";
import {
  createCodexWorkspaceTrustMatcher,
  matchWorkspaceMenu,
  type WorkspaceMenu,
} from "./target.ts";

type MatchedWorkspaceTrustMenu = NonNullable<
  ReturnType<ReturnType<typeof createCodexWorkspaceTrustMatcher>>
>;

export type WorkspaceTrustFrame = {
  readonly frame: TerminalSnapshot;
  readonly menu: MatchedWorkspaceTrustMenu;
  readonly identity: string;
  readonly revalidateLaunchEvidence: CodexLaunchTrustEvidence["isCurrent"];
};

export function createTrustFrameMatcher(evidence: CodexLaunchTrustEvidence) {
  const match = createCodexWorkspaceTrustMatcher({
    launchDirectoryPaths: evidence.aliases,
    targets: evidence.targets,
  });
  /** `parsed` is the frame's already recognized menu, which this reuses instead of parsing. */
  return (
    terminal: ElwoodTerminal,
    frame: TerminalSnapshot,
    parsed?: WorkspaceMenu,
  ): WorkspaceTrustFrame | undefined => {
    const menu = match(frame, disclosureRowFits(terminal), parsed);
    if (!menu) return undefined;
    const identity = workspaceTrustMenuIdentity(menu);
    return { frame, menu, identity, revalidateLaunchEvidence: evidence.isCurrent };
  };
}

/** Check whether this native frame can veto a pending answer without a matching launch scope. */
export function hasCompleteWorkspaceTrustDisclosure(
  terminal: ElwoodTerminal,
  frame: TerminalSnapshot,
  menu = matchWorkspaceMenu(frame.lines),
): boolean {
  return (
    menu !== undefined &&
    hasCompleteWorkspaceDisclosure(
      frame.lines,
      menu.headerRow,
      menu.layout.preludeLayout,
      disclosureRowFits(terminal),
    )
  );
}

function disclosureRowFits(terminal: ElwoodTerminal): RowFits {
  return ({ rowIndex, rightInsetCols }) =>
    hasUnwrappedRowEndPadding(terminal.xterm, {
      viewportRow: rowIndex,
      rightInsetColumns: rightInsetCols,
      allowAsciiPadding: rightInsetCols > 0,
    });
}

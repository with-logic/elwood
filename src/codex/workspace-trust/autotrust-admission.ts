/**
 * Under `autotrust`, answer a Codex workspace prompt only when the folder it names is the
 * session's launch target, from the launch evidence its workspace trust requests use
 * (PRD §5.4, C-TRUST-02, C-ATTN-07). A complete prompt naming another folder goes to a person.
 * One still painting, or naming no folder, waits, and the trust deadline hands it to a person if
 * it never completes. Without usable launch evidence a complete prompt goes to a person, and the
 * session is told once (`autotrust_unverified`, §5.7).
 */
import type { TrustAdmission } from "../../core/trust/types.ts";
import type { TrustCandidate } from "../../core/trust/view.ts";
import { settledLiveSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { CodexLaunchTrustEvidence } from "./launch-evidence.ts";
import { createTrustFrameMatcher, hasCompleteWorkspaceTrustDisclosure } from "./menu-frame.ts";
import { matchWorkspaceMenu } from "./target.ts";

export function codexAutotrustAdmission(
  terminal: () => ElwoodTerminal,
  evidence: CodexLaunchTrustEvidence | undefined,
  onUnverified: () => void,
): (view: TrustCandidate) => TrustAdmission {
  // A capture that timed out, or failed its checks and has no targets, can match nothing.
  const match = evidence?.targets.length ? createTrustFrameMatcher(evidence) : undefined;
  let warned = false;
  return (view) => {
    if (view.spec.id !== "workspace_trust") return "answer";
    const live = terminal();
    // The frame the responder reads, not native-only evidence: a host's own terminal output
    // must not end automatic trust for the session.
    const frame = settledLiveSnapshot(live);
    if (frame === undefined) return "wait";
    const menu = matchWorkspaceMenu(frame.lines);
    if (menu === undefined) return "unrecognized_menu";
    if (match?.(live, frame, menu)) return "answer";
    if (!hasCompleteWorkspaceTrustDisclosure(live, frame, menu)) return "wait";
    if (match === undefined && !warned) {
      warned = true;
      onUnverified();
    }
    return "human";
  };
}

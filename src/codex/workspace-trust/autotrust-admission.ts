/**
 * Under `autotrust`, answer a Codex workspace prompt only when the folder it names is the
 * session's launch target, from the launch evidence its workspace trust requests use
 * (PRD §5.4, C-TRUST-02, C-ATTN-07). A complete prompt naming another folder or none is held
 * for a person; one still painting waits, and the trust deadline holds it if it never completes.
 */
import type { TrustAdmission } from "../../core/trust/types.ts";
import type { TrustView } from "../../core/trust/view.ts";
import { settledLiveSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { CodexLaunchTrustEvidence } from "./launch-evidence.ts";
import { createTrustFrameMatcher, hasCompleteWorkspaceTrustDisclosure } from "./menu-frame.ts";

export function codexAutotrustAdmission(
  terminal: () => ElwoodTerminal,
  evidence: CodexLaunchTrustEvidence | undefined,
): (view: TrustView) => TrustAdmission {
  const match = evidence && createTrustFrameMatcher(evidence);
  return (view) => {
    if (view.kind !== "candidate" || view.spec.id !== "workspace_trust") return "answer";
    const live = terminal();
    // The frame the responder reads (`settledLiveSnapshot`), not native-only evidence: a
    // host's own terminal output must not end automatic trust for the session.
    const frame = settledLiveSnapshot(live);
    if (frame === undefined) return "wait";
    if (match?.(live, frame)) return "answer";
    return hasCompleteWorkspaceTrustDisclosure(live, frame) ? "hold" : "wait";
  };
}

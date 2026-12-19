/** Classify Codex turn evidence and permission holds (PRD §5.7, C-ATTN-02). */
import {
  type StatusDecision,
  type StatusEvidenceContext,
  type StatusEvidenceKind,
  statusTarget,
} from "../../runtime/status-evidence.ts";

export function turnEvidence(
  kind: StatusEvidenceKind,
  status: StatusDecision["from"],
  workingVisible: boolean,
) {
  const ordinaryEnd = kind === "hook_turn_ended" || kind === "rendered_turn_ended";
  const ended = ordinaryEnd || kind === "rollout_turn_ended";
  const cleared = kind === "blocking_prompt_cleared" && status === "blocked";
  const targetsReady =
    (kind !== "blocking_prompt_cleared" || cleared) &&
    statusTarget(kind, { workingVisible }) === "ready";
  return { ordinaryEnd, ended, cleared, targetsReady };
}

export function readinessHoldContext(
  evidence: ReturnType<typeof turnEvidence>,
  permissionHeld: boolean | undefined,
): StatusEvidenceContext | undefined {
  if (!(evidence.targetsReady && (permissionHeld || evidence.ordinaryEnd))) return;
  const reason = permissionHeld
    ? "a permission still holds input"
    : "waiting for the verified rollout scan";
  if (evidence.cleared) return { clearToRunning: true, cause: reason };
  return { holdReason: reason };
}

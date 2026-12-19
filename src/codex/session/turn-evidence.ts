/** Admit Codex turn evidence after checking pending input and rollout gates (PRD §5.7). */
import type { StatusEvidenceContext, StatusEvidenceKind } from "../../runtime/status-evidence.ts";

type EvidenceContext = {
  readonly blocked: boolean;
  readonly workingVisible: boolean;
  readonly permissionHeld: boolean | undefined;
  readonly pendingEnd: boolean;
};

export function turnEvidence(
  kind: StatusEvidenceKind,
  { blocked, workingVisible, permissionHeld, pendingEnd }: EvidenceContext,
) {
  const ordinaryEnd = kind === "hook_turn_ended" || kind === "rendered_turn_ended";
  const ended = ordinaryEnd || kind === "rollout_turn_ended";
  const cleared = kind === "blocking_prompt_cleared" && blocked;
  let hold: StatusEvidenceContext | undefined;
  if (permissionHeld && ended) hold = { holdReason: "a permission still holds input" };
  else if (permissionHeld && cleared && !workingVisible)
    // Closing the visible menu resumes the session without confirming work.
    hold = { permissionHeld: true, cause: "permission pending" };
  else if (ordinaryEnd && pendingEnd)
    hold = { holdReason: "waiting for the verified rollout scan" };
  return { ended, cleared, hold };
}

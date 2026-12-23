/** Classify Codex turn evidence and permission holds (PRD §5.7, C-ATTN-02). */
import {
  type SessionStatusEngine,
  type StatusDecision,
  type StatusEvidenceContext,
  type StatusEvidenceKind,
  statusTarget,
} from "../../runtime/status-evidence.ts";
import type { CodexInputConfirmation } from "./input-confirmation.ts";
import type { CodexSessionImpl } from "./instance.ts";
import type { CodexNativeTurns } from "./native-turns.ts";

export type RolloutSession = Pick<
  CodexSessionImpl,
  | "turnCommit"
  | "approvals"
  | "observeVerifiedBoundary"
  | "settleVerifiedRollout"
  | "captureHeldEnd"
  | "retryHeldEnd"
> &
  Partial<Pick<CodexSessionImpl, "observeRetainedRollout">>;

export function settleVerifiedEnd(
  nativeTurns: CodexNativeTurns,
  confirmation: CodexInputConfirmation,
  statusEngine: SessionStatusEngine,
  checks: Pick<Parameters<CodexNativeTurns["settleEnd"]>[0], "isCaughtUp" | "isInputBlocked">,
): void {
  nativeTurns.settleEnd({
    ...checks,
    recordHold: () =>
      statusEngine.submit("rollout_turn_ended", { holdReason: "input is still blocked" }),
    apply: (cause) => {
      confirmation.turnEnded();
      statusEngine.submit("rollout_turn_ended", { cause, verifiedInputClear: true });
    },
  });
}

/** Polling has stopped. Only retry an ending which already passed the committed
 * EOF check, and only while that exact ending still belongs to the live turn. */
export function retainHeldEnd(
  session: RolloutSession | undefined,
  deliver: (work: () => void) => void,
) {
  if (!session) return;
  const stillHeld = session.captureHeldEnd();
  if (!stillHeld) return;
  session.retryHeldEnd = () =>
    deliver(() => {
      session.settleVerifiedRollout(stillHeld);
      if (!stillHeld()) session.retryHeldEnd = undefined;
    });
  session.retryHeldEnd();
}

/** Startup clearance can reveal a boot spinner before any prompt is writable. */
export function turnEvidence(
  kind: StatusEvidenceKind,
  status: StatusDecision["from"],
  workingVisible: boolean,
) {
  const ordinaryEnd = kind === "hook_turn_ended" || kind === "rendered_turn_ended";
  const turnEndEvidence = ordinaryEnd || kind === "rollout_turn_ended";
  const clearanceEvidence = kind === "blocking_prompt_cleared" && status === "blocked";
  const target = statusTarget(kind, { workingVisible });
  const targetsReady =
    (kind !== "blocking_prompt_cleared" || clearanceEvidence) && target === "ready";
  const targetsRunning = target === "running";
  return { ordinaryEnd, turnEndEvidence, clearanceEvidence, targetsReady, targetsRunning };
}

/** Only the owning rollout can retry its ending after a permission clears. */
export function readinessHoldContext(
  evidence: ReturnType<typeof turnEvidence>,
  permissionHeld: boolean | undefined,
): StatusEvidenceContext | undefined {
  if (!(evidence.targetsReady && (permissionHeld || evidence.ordinaryEnd))) return;
  const reason = permissionHeld
    ? "a permission still holds input"
    : "waiting for the verified rollout scan";
  if (evidence.clearanceEvidence) return { clearToRunning: true, cause: reason };
  return { holdReason: reason };
}

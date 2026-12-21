/** Apply an unblocked native Stop under the captured caller and root fences (PRD §5.7). */
import { confirmNativeBoundary } from "../../core/simple/native-boundary.ts";
import type { CodexHookEventFor } from "../hooks/index.ts";
import { permissionStopReason } from "./approval/types.ts";
import type { CodexSessionImpl } from "./instance.ts";
import type { CodexNativeTurns } from "./native-turns.ts";

export function captureStopFence(
  turns: CodexNativeTurns,
  event: CodexHookEventFor<"Stop">,
  withoutPermission: () => boolean,
  eligible: () => boolean,
) {
  const rootStop = !("agent_id" in event);
  const canShare = () => rootStop && withoutPermission();
  const ownsTurn = turns.captureStop(event.turn_id, canShare);
  const matchesRoot = turns.captureStop(event.turn_id);
  // Undefined allows the requested action. A string explains why to hold it.
  // A late root Stop can prove the draft owner's end after rendered readiness
  // without replaying the turn-end transition. The same input fences still apply.
  return (draftOnly = false) => {
    if (eligible()) {
      if (draftOnly ? canShare() && turns.resolveRootOwner(event.turn_id, "ended") : ownsTurn())
        return undefined;
      if (rootStop && matchesRoot()) return permissionStopReason;
    }
    return "the Stop no longer owns the current Codex submission";
  };
}

export function applyStopLifecycle(
  session: CodexSessionImpl,
  event: CodexHookEventFor<"Stop">,
  stopHold: ReturnType<CodexSessionImpl["captureStop"]>,
  approve: () => boolean | string | undefined,
): void {
  const ignoreStopAndRecordDraftOwnerEnd = (reason: string) => {
    const completed = !stopHold(true);
    session.ignoreStop(reason);
    if (completed) session.inputConfirmation.noteQueuedDraftOwnerEnded(event.turn_id);
  };
  const before = stopHold();
  if (before) {
    ignoreStopAndRecordDraftOwnerEnd(before);
    return;
  }
  const approval = approve();
  if (approval === false) return;
  if (typeof approval === "string") {
    session.ignoreStop(approval);
    return;
  }
  const signal = event.last_assistant_message ?? "";
  confirmNativeBoundary(session, { kind: "stop", turnId: event.turn_id, signal });
  const after = stopHold();
  if (after) ignoreStopAndRecordDraftOwnerEnd(after);
  else session.settleOwnedStop(() => !stopHold(), !("agent_id" in event));
}

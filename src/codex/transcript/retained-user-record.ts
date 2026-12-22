/** Read a committed user message within the current verified root rollout (C-API-81). */
import { isRecord } from "../../core/predicates.ts";
import { payloadOf } from "./payload.ts";
import type { CodexRolloutBoundary } from "./rollout-boundary.ts";
import { rootTurnId } from "./root-turn-id.ts";

function retainedUserRecord(item: unknown, activeTurnId: string | undefined) {
  if (!(activeTurnId && isRecord(item)) || item["type"] !== "event_msg") return undefined;
  const payload = payloadOf(item);
  if (payload?.["type"] !== "user_message" || typeof payload["message"] !== "string")
    return undefined;
  const attributed =
    payload["turn_id"] !== undefined ||
    payload["root_turn_id"] !== undefined ||
    payload["turn_attribution"] !== undefined;
  if (payload["parent_turn_id"] != null || (attributed && rootTurnId(payload) !== activeTurnId))
    return undefined;
  const timestamp = item["timestamp"];
  const recordedAt = typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
  return Number.isFinite(recordedAt)
    ? { turnId: activeTurnId, message: payload["message"], recordedAt }
    : undefined;
}

/** Only a live root start in this file can give a legacy message record its turn ID. */
export function watchRetainedUserRecords() {
  let root: { path: string; turnId: string } | undefined;
  return (
    path: string,
    item: unknown,
    boundary: CodexRolloutBoundary | undefined,
    accept?: (turnId: string, message: string, recordedAt: number) => void,
  ) => {
    if (boundary?.phase === "start") root = { path, turnId: boundary.turnId };
    else if (boundary?.phase === "end" && path === root?.path && boundary.turnId === root.turnId)
      root = undefined;
    const user = retainedUserRecord(item, root?.path === path ? root.turnId : undefined);
    if (user) accept?.(user.turnId, user.message, user.recordedAt);
  };
}

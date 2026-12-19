/** Read root events from a verified Codex rollout for permission clearance (PRD §5.7). */
import { isRecord } from "../../../core/predicates.ts";
import { payloadOf } from "../../transcript/payload.ts";
import { rootTurnId } from "../../transcript/root-turn-id.ts";

export function permissionRecord(nativeSessionId: string | undefined, row: unknown) {
  if (!isRecord(row) || row["type"] !== "event_msg") return;
  const payload = payloadOf(row);
  if (!payload || nativeSessionId === undefined) return;
  const turnId = rootTurnId(payload);
  const threadId = payload["thread_id"];
  if (!turnId || (threadId !== undefined && threadId !== nativeSessionId)) return;
  return { nativeSessionId, turnId, threadId, payload, timestamp: row["timestamp"] };
}

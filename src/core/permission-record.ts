/** Native permission completion records for a known thread and turn (PRD §5.3). */
import { isTurnEndPayload } from "../codex/transcript/turn-end.ts";
import type { ElwoodActivityEvent } from "./activity/index.ts";
import { isRecord } from "./predicates.ts";

type Turn = { id: string; nativeSessionId: string };
export function permissionResultRecord(
  event: ElwoodActivityEvent,
  row: Readonly<Record<string, unknown>>,
  turn: Turn,
): { timestampMs: number; toolId?: string } | undefined {
  if (typeof row["timestamp"] !== "string") return;
  const timestampMs = Date.parse(row["timestamp"]);
  if (event.agent === "claude") {
    if (
      event.kind === "tool_result" &&
      event.toolUseId &&
      row["type"] === "user" &&
      row["isSidechain"] === false &&
      row["sessionId"] === turn.nativeSessionId &&
      row["promptId"] === turn.id
    )
      return { timestampMs, toolId: event.toolUseId };
    return;
  }
  const payload = row["payload"];
  if (
    row["type"] !== "event_msg" ||
    !isRecord(payload) ||
    payload["turn_id"] !== turn.id ||
    (payload["thread_id"] !== undefined && payload["thread_id"] !== turn.nativeSessionId)
  )
    return;
  if (isTurnEndPayload(payload)) return { timestampMs };
  const item = payload["item"];
  if (
    payload["type"] === "item_completed" &&
    payload["thread_id"] !== undefined &&
    isRecord(item) &&
    item["type"] === "CommandExecution" &&
    typeof item["id"] === "string"
  )
    return { timestampMs, toolId: item["id"] };
  return;
}

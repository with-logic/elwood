/**
 * Recognizes committed start, completion and abort records for rollout-driven status.
 * Implements PRD §7A.3 for the native question lifecycle (§5.10) and for the shutdown
 * wait on a turn's commit (§5.7, C-LIFE-13), so both read one list.
 */

import { isRecord } from "../../core/predicates.ts";
import { payloadOf } from "./payload.ts";

const turnEndPayloadTypes: ReadonlySet<string> = new Set([
  "task_complete",
  "turn_complete",
  "turn_aborted",
  "turn_failed",
]);

/** Whether a rollout item's `payload` records that a turn ended. */
export function isTurnEndPayload(payload: Readonly<Record<string, unknown>>): boolean {
  const type = payload["type"];
  return typeof type === "string" && turnEndPayloadTypes.has(type);
}

const boundaryTypes = ["task_started", "task_complete", "turn_aborted"] as const;

/** A native turn boundary detached from the mutable public transcript event (§7A.3). */
export type CodexRolloutBoundary = {
  readonly type: (typeof boundaryTypes)[number];
  readonly turnId: string;
};

export function codexRolloutBoundary(item: unknown): CodexRolloutBoundary | undefined {
  if (!isRecord(item) || item["type"] !== "event_msg") return undefined;
  const payload = payloadOf(item);
  if (!payload) return undefined;
  const type = boundaryTypes.find((name) => name === payload["type"]);
  if (!type) return undefined;
  const turnId = payload["turn_id"];
  if (typeof turnId !== "string" || !turnId.trim()) return undefined;
  if (payload["root_turn_id"] !== undefined && payload["root_turn_id"] !== turnId) return undefined;
  const attribution = payload["turn_attribution"];
  if (isRecord(attribution) && attribution["parent_turn_id"] != null) return undefined;
  return { type, turnId };
}

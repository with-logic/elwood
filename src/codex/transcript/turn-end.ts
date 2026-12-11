/**
 * Recognizes committed start, completion and abort records for rollout-driven status.
 * Implements PRD §7A.3 for the native question lifecycle (§5.10) and for the shutdown
 * wait on a turn's commit (§5.7, C-LIFE-13), so both read one list.
 */

import { isRecord } from "../../core/predicates.ts";
import { payloadOf } from "./payload.ts";
import { rootTurnId } from "./root-turn-start.ts";

// Codex 0.175 records task_complete and turn_aborted. The question and shutdown readers
// also recognize turn_complete and turn_failed as compatibility spellings.
const rolloutBoundaryPhase = {
  task_started: "start",
  task_complete: "end",
  turn_complete: "end",
  turn_aborted: "end",
  turn_failed: "end",
} as const satisfies Record<string, "start" | "end">;

type BoundaryType = keyof typeof rolloutBoundaryPhase;

function isBoundaryType(type: unknown): type is BoundaryType {
  return typeof type === "string" && Object.hasOwn(rolloutBoundaryPhase, type);
}

/** Whether a rollout item's payload records that a turn ended. */
export function isTurnEndPayload(payload: Readonly<Record<string, unknown>>): boolean {
  const type = payload["type"];
  return isBoundaryType(type) && rolloutBoundaryPhase[type] === "end";
}

/** A native turn boundary detached from the mutable public transcript event (§7A.4). */
export type CodexRolloutBoundary<T extends BoundaryType = BoundaryType> = {
  [K in T]: {
    readonly type: K;
    readonly phase: (typeof rolloutBoundaryPhase)[K];
    readonly turnId: string;
  };
}[T];

function boundaryFor<T extends BoundaryType>(type: T, turnId: string): CodexRolloutBoundary<T> {
  return { type, phase: rolloutBoundaryPhase[type], turnId };
}

export function codexRolloutBoundary(item: unknown): CodexRolloutBoundary | undefined {
  if (!isRecord(item) || item["type"] !== "event_msg") return undefined;
  const payload = payloadOf(item);
  if (!payload) return undefined;
  const type = payload["type"];
  if (!isBoundaryType(type)) return undefined;
  const turnId = rootTurnId(payload);
  return turnId === undefined ? undefined : boundaryFor(type, turnId);
}

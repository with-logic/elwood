/** Identify the root turn a Codex rollout payload belongs to (PRD §5.7). */
import { isRecord } from "../../core/predicates.ts";

/** Accept a turn ID only when the available native attribution agrees that it belongs to the root. */
export function rootTurnId(payload: Readonly<Record<string, unknown>>): string | undefined {
  const turnId = payload["turn_id"];
  if (typeof turnId !== "string" || !turnId.trim()) return undefined;
  if (payload["root_turn_id"] !== undefined && payload["root_turn_id"] !== turnId) return undefined;
  const attribution = payload["turn_attribution"];
  if (attribution === undefined) return turnId;
  if (!isRecord(attribution) || attribution["parent_turn_id"] != null) return undefined;
  if (attribution["root_turn_id"] !== undefined && attribution["root_turn_id"] !== turnId)
    return undefined;
  if (attribution["turn_id"] !== undefined && attribution["turn_id"] !== turnId) return undefined;
  return turnId;
}

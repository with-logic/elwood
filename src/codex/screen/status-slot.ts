/**
 * Codex's configured composer by structure alone, for native input-loop readiness (PRD §5.3,
 * C-API-28): under the last composer row, after the rule Codex 0.174 draws, an indented row that
 * is not the shortcuts hint, and no numbered option list at or under that caret. Codex's boot
 * composer has only the hint there. The row's words (model, effort, tier, directory) are not
 * read, so a renamed model cannot hide it.
 */
import { createNativeBootFrameMatcher } from "../../runtime/readiness/boot-frame.ts";
import { numberedOptionListBelowMarker } from "../../runtime/readiness/option-list.ts";
import { composerRowStart } from "./clearance.ts";

/** Codex's header drawn alone while it loads (C-ATTN-11). */
export const isCodexBootFrame = createNativeBootFrameMatcher(/>_ OpenAI Codex \(v\d+\.\d+\.\d+/);

/** Codex's shortcuts hint: `? for shortcuts`, `← for agents`, at column zero or two. */
const hintRow = /^(?: {2})?(?:← for agents|\? for shortcuts)/;
const statusSlotRow = /^ {2}\S/;

export function codexStatusSlotFilled(frame: string): boolean {
  const rows = frame.split("\n").map((row) => row.trimEnd());
  const at = rows.findLastIndex((row) => composerRowStart.test(row));
  if (at < 0 || numberedOptionListBelowMarker(frame, composerRowStart)) return false;
  const below = rows.slice(at + 1);
  const footer = /^─+$/.test(below[0] ?? "") ? below.slice(1) : below;
  return footer.some((row) => statusSlotRow.test(row) && !hintRow.test(row));
}

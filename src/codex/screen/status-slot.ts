/**
 * Codex's configured composer by structure alone, for native input-loop readiness (PRD §5.3,
 * C-API-28). Beneath the last composer row Codex draws its status row and, under it, its shortcuts
 * hint, both indented two spaces; its boot composer draws only the hint. So the status row shows
 * as an indented row with another beneath it, or, drawn alone, as the one indented row carrying
 * its ` · ` separator. A numbered choice at the caret, on, under or in the block above it, is a
 * question instead. No model, effort, tier or hint wording is read.
 */
import { createNativeBootFrameMatcher } from "../../runtime/readiness/boot-frame.ts";
import { hasNumberedChoiceAtCaret } from "../../runtime/readiness/option-list.ts";
import { composerRowStart } from "./clearance.ts";

/** Codex's header drawn alone while it loads (C-ATTN-11). */
export const isCodexBootFrame = createNativeBootFrameMatcher(/>_ OpenAI Codex \(v\d+\.\d+\.\d+/);

const indented = /^ {2}\S/;

export function codexStatusSlotFilled(frame: string): boolean {
  const rows = frame.split("\n");
  const at = rows.findLastIndex((row) => composerRowStart.test(row));
  if (at < 0 || hasNumberedChoiceAtCaret(rows, at)) return false;
  const footer = rows.slice(at + 1).filter((row) => indented.test(row));
  return footer.length > 1 || / · \S/.test(footer[0] ?? "");
}

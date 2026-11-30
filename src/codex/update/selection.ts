/** Selects the safe Codex update options in native menu order (PRD §5.5, §5.13, C-CODEX-12, C-ATTN-13). */
import type { NumberedOption } from "../../core/terminal-options.ts";
import { updateDialogOptions } from "./layout.ts";

export const codexUpdateOptionPattern = /continue\s*without\s*updat|skip|not\s*now|later/i;
export const codexUpdateActionPattern = /update\s+now/i;

/**
 * Skip choices after the update action, in native order. Only automatic skips support
 * native layouts without the action row (C-CODEX-12, C-ATTN-13).
 */
export function skipRows<Row extends { readonly label: string }>(
  rows: readonly Row[],
  missingAction?: "allow",
): Row[] {
  const actionIndex = rows.findIndex((row) => codexUpdateActionPattern.test(row.label));
  if (actionIndex < 0 && missingAction === undefined) return [];
  const candidates = actionIndex < 0 ? rows : rows.slice(actionIndex + 1);
  return candidates.filter(
    (row) => codexUpdateOptionPattern.test(row.label) && !codexUpdateActionPattern.test(row.label),
  );
}

/** Elwood's own skip types the first skip row on initial dispatch and on each retry. */
export function safeUpdateOption(
  frameText: string,
  options: readonly NumberedOption[] = updateDialogOptions(frameText) ?? [],
): NumberedOption | undefined {
  return skipRows(options, "allow")[0];
}

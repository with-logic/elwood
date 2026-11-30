/** Selects the safe Codex update options in native menu order (PRD §5.5, §5.13, C-CODEX-12, C-ATTN-13). */
import type { NumberedOption } from "../../core/terminal-options.ts";
import { updateDialogOptions } from "./layout.ts";

export const codexUpdateOptionPattern = /continue\s*without\s*updat|skip|not\s*now|later/i;
export const codexUpdateActionPattern = /update\s+now/i;

/**
 * The skip-shaped rows after the update action, in native order: the rows Elwood's skip or
 * a host's answer may type, never one before the action (C-CODEX-12, C-ATTN-13).
 */
export function skipRows<Row extends { readonly label: string }>(rows: readonly Row[]): Row[] {
  const actionIndex = rows.findIndex((row) => codexUpdateActionPattern.test(row.label));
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
  return skipRows(options)[0];
}

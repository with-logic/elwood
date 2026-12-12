/** Verify composer geometry and native footer evidence (C-API-37, C-API-76). */
import { codexComposerRowsEmpty, hasNativeDialogEvidence } from "../clearance.ts";
import { liveInputFooter } from "./footer.ts";
import { withoutLiveInputHistory } from "./history.ts";

type Geometry = { readonly cursorRow: number; readonly cols: number };

/** An extended footer is usable and also eligible for a content-free warning. */
export function classifyLiveInputComposer(
  rows: readonly string[],
  geometry: Geometry,
  staged: boolean,
  terminalTitle: string,
): "known" | "extended" | undefined {
  if (codexComposerRowsEmpty(rows, geometry)) return "known";
  const { cursorRow, cols } = geometry;
  const composerRow = rows[cursorRow];
  if (composerRow === undefined) return undefined;
  const below = rows.slice(cursorRow + 1);
  if (hasNativeDialogEvidence(below, true)) return undefined;
  const footer = liveInputFooter(below, cols, staged, terminalTitle);
  if (!footer) return undefined;
  const above = withoutLiveInputHistory(rows.slice(0, cursorRow), cols);
  if (!codexComposerRowsEmpty([...above, composerRow, ...footer.core], geometry)) return undefined;
  return footer.extended ? "extended" : "known";
}

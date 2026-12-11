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
  title: string,
): "known" | "extended" | undefined {
  if (codexComposerRowsEmpty(rows, geometry)) return "known";
  const { cursorRow, cols } = geometry;
  const below = rows.slice(cursorRow + 1);
  if (hasNativeDialogEvidence(below, true)) return undefined;
  const footer = liveInputFooter(below, cols, staged, title);
  if (!footer) return undefined;
  const above = withoutLiveInputHistory(rows.slice(0, cursorRow), cols);
  if (!codexComposerRowsEmpty([...above, rows[cursorRow]!, ...footer.core], geometry))
    return undefined;
  return footer.extended ? "extended" : "known";
}

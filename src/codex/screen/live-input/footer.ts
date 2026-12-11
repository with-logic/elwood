/** Recognize the footer of a cursor-proven native input surface (C-API-37, C-API-76). */
import { classifyCodexFooter, codexInputFooterHint, normalizeCodexFooterRow } from "../footer.ts";
import { codexWorkingTitle } from "../working.ts";

const titleItem = /^ {2}· (\S.*)$/;
const directory = /^(?:[~/]|[A-Z]:[\\/])/;
const informationalRow = /^ {2}\p{L}.*[^?]$/u;
const keyPrompt = /^ {2}(?:press|enter|return|select|choose|confirm|cancel|tab|esc)\b/i;

/** `core` supplies the composer geometry. `extended` asks the session to report unfamiliar rows. */
export function liveInputFooter(
  rows: readonly string[],
  cols: number,
  staged: boolean,
  terminalTitle: string,
) {
  const footer = rows.map(normalizeCodexFooterRow);
  const hint = footer.findLastIndex((row) => codexInputFooterHint(row, staged));
  const working = codexWorkingTitle.test(terminalTitle);
  const threadTitle = terminalTitle.replace(codexWorkingTitle, "").match(/^(.+) \| /)?.[1];
  let hasTitle = false;
  let extended = false;
  // The configured status row anchors the footer. A carried title is one native field.
  // Other informational rows need native shortcut chrome as a second independent anchor.
  for (let end = footer.findLastIndex((row) => row !== "") + 1; end > 0; end--) {
    const core = footer.slice(0, end);
    if (classifyCodexFooter(core, cols)?.hasStatus)
      return !extended || working || hasTitle ? { core, extended } : undefined;
    const row = footer[end - 1]!;
    if (row === "" || end - 1 === hint) continue;
    const candidateTitle = titleItem.exec(row)?.[1];
    const titlePreview = working && candidateTitle !== undefined && !directory.test(candidateTitle);
    if (!hasTitle && threadTitle !== undefined && candidateTitle === threadTitle) hasTitle = true;
    else if (hint >= 0 && (informationalRow.test(row) || titlePreview) && !keyPrompt.test(row))
      extended = true;
    else return undefined;
  }
  return undefined;
}

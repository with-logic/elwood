/** Recognize the footer of a cursor-proven native input surface (C-API-37, C-API-76). */
import { classifyCodexFooter, codexInputFooterHint, normalizeCodexFooterRow } from "../footer.ts";
import { codexWorkingTitle } from "../working.ts";

const titleItem = /^ {2}· (\S.*)$/;
const directory = /^(?:[~/]|[A-Z]:[\\/])/;
// An unfamiliar footer question can ask for input. Only informational rows qualify here.
const informationalFooterRow = /^ {2}\p{L}.*[^?]$/u;
const keyPrompt = /^ {2}(?:press|enter|return|select|choose|confirm|cancel|tab|esc)\b/i;

/** `core` supplies the composer geometry. `extended` asks the session to report unfamiliar rows. */
export function liveInputFooter(
  rows: readonly string[],
  cols: number,
  staged: boolean,
  terminalTitle: string,
) {
  const footer = rows.map(normalizeCodexFooterRow);
  const shortcutIndex = footer.findLastIndex((row) => codexInputFooterHint(row, staged));
  const hasNativeShortcut = shortcutIndex >= 0;
  const working = codexWorkingTitle.test(terminalTitle);
  const threadTitle = terminalTitle.replace(codexWorkingTitle, "").match(/^(.+) \| /)?.[1];
  let hasCorroboratedTitle = false;
  let extended = false;
  // The configured status row anchors the footer. A carried title is one native field.
  // Other informational rows need native shortcut chrome as a second independent anchor.
  for (let end = footer.findLastIndex((row) => row !== "") + 1; end > 0; end--) {
    const core = footer.slice(0, end);
    if (classifyCodexFooter(core, cols)?.hasStatus) {
      const hasIndependentNativeEvidence = working || hasCorroboratedTitle;
      const accepted = !extended || hasIndependentNativeEvidence;
      return accepted ? { core, extended } : undefined;
    }
    const row = footer[end - 1]!;
    if (row === "" || end - 1 === shortcutIndex) continue;
    const candidateTitle = titleItem.exec(row)?.[1];
    const titlePreview = working && candidateTitle !== undefined && !directory.test(candidateTitle);
    const matchesLiveTitle =
      !hasCorroboratedTitle && threadTitle !== undefined && candidateTitle === threadTitle;
    const canExtend =
      hasNativeShortcut &&
      (informationalFooterRow.test(row) || titlePreview) &&
      !keyPrompt.test(row);
    if (matchesLiveTitle) hasCorroboratedTitle = true;
    else if (canExtend) extended = true;
    else return undefined;
  }
  return undefined;
}

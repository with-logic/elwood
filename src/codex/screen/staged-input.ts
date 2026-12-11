/** Codex draft recovery and settled native input targets (PRD §5.3, C-API-56, C-API-76). */
import { imageChipCount } from "../../core/images/chip-wait.ts";
import { emptyInputFrame } from "../../core/input/empty-frame.ts";
import {
  readCandidateComposerFrame,
  readStagedComposerFrame,
  readStagedWhitespace,
} from "../../core/input/staged-composer.ts";
import { readScreenFacts } from "../../core/screen-facts.ts";
import { cachedLiveSnapshot, ptyDrawnCols } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { codexScreenFactTable } from "../screen-table.ts";
import {
  codexComposerRowsEmpty,
  codexDefaultPlaceholder,
  hasNativeDialogEvidence,
} from "./clearance.ts";
import { codexEmptyInputFrame, codexEmptyInputMatcherFor } from "./empty-input.ts";
import { liveInputFooter } from "./live-input/footer.ts";
import { withoutLiveInputHistory } from "./live-input/history.ts";

export function codexInputStaged(terminal: ElwoodTerminal, payload: string): boolean {
  return prepareCodexStaged(terminal, payload)();
}

function prepareCodexStaged(terminal: ElwoodTerminal, payload: string): () => boolean {
  let lastLine: string | undefined;
  let whitespaceOnly: boolean | undefined;
  const matchesEmptyInput = codexEmptyInputMatcherFor(terminal);
  return () => {
    const current = readCandidateComposerFrame(terminal, codexScreenFactTable);
    const prompt = current?.frame.lines.findLast(
      (row, index) => index <= current.cursorRow && /^[›»](?:[ \u00a0]|$)/.test(row),
    );
    const placeholder = `${prompt?.charAt(0) ?? "›"} ${codexDefaultPlaceholder}`;
    if (readStagedWhitespace(current, matchesEmptyInput, placeholder)) {
      whitespaceOnly ??= payload.length > 0 && payload.trim().length === 0;
      return whitespaceOnly;
    }
    const draft = readStagedComposerFrame(current, matchesEmptyInput, placeholder);
    if (draft === undefined) return false;
    if (imageChipCount(draft) > 0) return true;
    // Derive only after a live draft exists; retain only for this recovery sequence.
    lastLine ??= normalizedLastLine(payload);
    return lastLine.length > 0 && draft.slice(2).replace(/\s+/gu, " ").includes(lastLine);
  };
}

function normalizedLastLine(payload: string): string {
  const trimmed = payload.trim();
  // CR/LF delimit native rows; tabs and other whitespace normalize only within the last row.
  const start = Math.max(trimmed.lastIndexOf("\r"), trimmed.lastIndexOf("\n")) + 1;
  return trimmed.slice(start).trim().replace(/\s+/gu, " ");
}

/** Native geometry can also verify a draft after a queued paste. */
function hasStagedComposer(
  terminal: ElwoodTerminal,
  matcher: ReturnType<typeof codexEmptyInputMatcherFor>,
): boolean {
  const current = readCandidateComposerFrame(terminal, codexScreenFactTable, true);
  return ["›", "»"].some((prefix) => {
    const empty = `${prefix} ${codexDefaultPlaceholder}`;
    return Boolean(
      readStagedComposerFrame(current, matcher, empty) ||
        readStagedWhitespace(current, matcher, empty),
    );
  });
}

/** Keep draft recovery idle-only. The queued write checks can also prove a working composer
 * and reserve a fresh empty frame after guidance pasted during native work. */
export function createCodexRecoveryComposer(terminal: ElwoodTerminal, warnFooter: () => void) {
  const matchesLiveInput = (staged: boolean) => (rows: readonly string[], cursorRow: number) => {
    const cols = ptyDrawnCols(terminal);
    const geometry = { cursorRow, cols };
    if (codexComposerRowsEmpty(rows, geometry)) return true;
    const below = rows.slice(cursorRow + 1);
    if (hasNativeDialogEvidence(below, true)) return false;
    const footer = liveInputFooter(below, cols, staged, terminal.title);
    if (!footer) return false;
    const above = withoutLiveInputHistory(rows.slice(0, cursorRow), cols);
    if (!codexComposerRowsEmpty([...above, rows[cursorRow]!, ...footer.core], geometry))
      return false;
    if (footer.extended) warnFooter();
    return true;
  };
  const workingEmpty = matchesLiveInput(false);
  const liveDraft = matchesLiveInput(true);
  return {
    prepareStaged: (payload: string) => prepareCodexStaged(terminal, payload),
    emptyFrame: () => codexEmptyInputFrame(terminal),
    workingEmptyFrame: () => emptyInputFrame(terminal, workingEmpty),
    stagedFrame: () => hasStagedComposer(terminal, liveDraft),
    requiresFreshEmptyAfterGuidance: () =>
      readScreenFacts(codexScreenFactTable, {
        text: cachedLiveSnapshot(terminal).text,
        title: terminal.title,
      }).facts.working_visible,
  };
}

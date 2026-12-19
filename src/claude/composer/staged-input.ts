/**
 * An idle staged Claude draft can clear attention. Queued input can also target a
 * verified staged composer during work (PRD §5.3, C-ATTN-02, C-ATTN-09).
 */
import { createVerifiedImageCountReader } from "../../core/images/verified-count.ts";
import {
  readCandidateComposerFrame,
  readStagedComposerFrame,
} from "../../core/input/staged-composer.ts";
import { createFrameFactReader, type FrameFactReader } from "../../core/screen-facts.ts";
import type { TrustClearance } from "../../core/trust/clearance.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { claudeScreenFactTable } from "../screen-table.ts";
import { claudeDrawnInputCursor } from "./cursor.ts";
import {
  claudeEmptyInputFrame,
  claudeEmptyInputRows,
  claudeWorkingEmptyInputFrame,
} from "./empty-input.ts";
import { claudeTokenCount } from "./footer.ts";
import { createClaudeModalEscapeCapture } from "./modal-escape.ts";

// Captured Claude 2.1.281 staged-only hints; these do not establish empty input.
const stagedFooter = new RegExp(
  String.raw`^\s*(?:paste again to expand(?: +${claudeTokenCount})?|Ctrl\+Y to paste deleted text|ctrl\+g to edit in Nvim)\s*$`,
);
const matchesEmptyInputWithStagedFooter = (rows: readonly string[], cursorRow: number) =>
  claudeEmptyInputRows(rows, cursorRow, (row) => stagedFooter.test(row));
/** Claude's candidate frame: hardware cursor, or its drawn input cursor while hidden (§5.4). */
const readClaudeCandidateFrame = (
  terminal: ElwoodTerminal,
  acceptWorking = false,
  readFacts?: FrameFactReader,
) =>
  readCandidateComposerFrame(
    terminal,
    claudeScreenFactTable,
    acceptWorking,
    readFacts,
    claudeDrawnInputCursor,
  );

export function claudeInputStaged(terminal: ElwoodTerminal): boolean {
  return /\[Pasted text|\[Image #\d+\]/.test(
    readStagedComposerFrame(
      readClaudeCandidateFrame(terminal),
      matchesEmptyInputWithStagedFooter,
      "❯ ",
    ) ?? "",
  );
}

/**
 * True when `text` is the live frame and it shows Claude's verified composer holding a
 * staged draft, text or pill, with no dialog or working indicator. A paste written just
 * before a dialog painted is still staged when the dialog closes, so this frame, not an
 * empty composer, is what lets that paste's held Enter submit it.
 */
export function claudeStagedComposerClearance(readTerminal: () => ElwoodTerminal): TrustClearance {
  return (text) => {
    const current = readClaudeCandidateFrame(readTerminal());
    return (
      current?.frame.text === text &&
      readStagedComposerFrame(current, matchesEmptyInputWithStagedFooter, "❯ ") !== undefined
    );
  };
}

export function createClaudeNativeComposerInput(terminal: ElwoodTerminal) {
  const readFacts = createFrameFactReader(claudeScreenFactTable);
  const emptyFrame = () => claudeEmptyInputFrame(terminal);
  const workingEmptyFrame = () => claudeWorkingEmptyInputFrame(terminal);
  const stagedDraft = () =>
    readStagedComposerFrame(
      readClaudeCandidateFrame(terminal, true, readFacts),
      matchesEmptyInputWithStagedFooter,
      "❯ ",
    );
  return {
    prepareStaged: () => () => claudeInputStaged(terminal),
    emptyFrame,
    workingEmptyFrame,
    stagedFrame: () => stagedDraft() !== undefined,
    imageChipCount: createVerifiedImageCountReader(
      terminal,
      emptyFrame,
      workingEmptyFrame,
      stagedDraft,
    ),
    captureModalEscape: createClaudeModalEscapeCapture(terminal),
  };
}

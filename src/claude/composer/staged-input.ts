/**
 * Claude staged text and image chips count only inside the live idle composer (PRD §5.3).
 * A staged draft in that composer is also attention clearance (C-ATTN-02, C-ATTN-09).
 */
import type { StagedEnterEvidence } from "../../core/input/paste-guard.ts";
import {
  readCandidateComposerFrame,
  readStagedComposer,
  readStagedComposerFrame,
} from "../../core/input/staged-composer.ts";
import { readScreenFacts } from "../../core/screen-facts.ts";
import type { TrustClearance } from "../../core/trust/clearance.ts";
import { captureNativePaintGeneration, settledPtySnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { claudeScreenFactTable } from "../screen-table.ts";
import {
  claudeEmptyInputFrame,
  claudeEmptyInputRows,
  claudeWorkingEmptyInputFrame,
} from "./empty-input.ts";
import { claudeTokenCount } from "./footer.ts";

// Captured Claude 2.1.281 staged-only hints; these do not establish empty input.
const stagedFooter = new RegExp(
  String.raw`^\s*(?:paste again to expand(?: +${claudeTokenCount})?|Ctrl\+Y to paste deleted text|ctrl\+g to edit in Nvim)\s*$`,
);
const matchesEmptyInputWithStagedFooter = (rows: readonly string[], cursorRow: number) =>
  claudeEmptyInputRows(rows, cursorRow, (row) => stagedFooter.test(row));

export function claudeInputStaged(terminal: ElwoodTerminal): boolean {
  return /\[Pasted text|\[Image #\d+\]/.test(
    readStagedComposer(terminal, matchesEmptyInputWithStagedFooter, claudeScreenFactTable, "❯ ") ??
      "",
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
    const current = readCandidateComposerFrame(readTerminal(), claudeScreenFactTable);
    return (
      current?.frame.text === text &&
      readStagedComposerFrame(current, matchesEmptyInputWithStagedFooter, "❯ ") !== undefined
    );
  };
}

/** A compressed paste can only be identified from its first native paint before a dialog. */
function captureStagedEnter(terminal: ElwoodTerminal, payload: string): StagedEnterEvidence {
  const nativePaint = captureNativePaintGeneration(terminal);
  const beganEmpty =
    settledPtySnapshot(terminal) !== undefined && claudeEmptyInputFrame(terminal) !== undefined;
  const priorDraft = readStagedComposer(
    terminal,
    matchesEmptyInputWithStagedFooter,
    claudeScreenFactTable,
    "❯ ",
  );
  let lineBreaks = 0;
  for (let index = 0; index < payload.length; index += 1)
    if (payload[index] === "\n") lineBreaks += 1;
  let pill: string | undefined;
  return {
    dialog() {
      const frame = settledPtySnapshot(terminal);
      if (!frame) return undefined;
      const { facts } = readScreenFacts(claudeScreenFactTable, {
        text: frame.text,
        title: terminal.title,
      });
      if (!facts.blocking_prompt_visible) return undefined;
      const option = frame.lines[frame.cursorY];
      const inOptions = option !== undefined && /^\s+(?:❯\s*)?\d+\.\s+\S/u.test(option);
      const hasDismissalHint = frame.lines
        .slice(frame.cursorY + 1, frame.cursorY + 7)
        .some((row) => /\bEsc to cancel\b/.test(row));
      return inOptions && hasDismissalHint ? "escape" : "blocking";
    },
    observeDraft(canIdentifyPill) {
      const frame = settledPtySnapshot(terminal);
      if (!frame || nativePaint?.() === undefined) return "unknown";
      const current = readCandidateComposerFrame(terminal, claudeScreenFactTable);
      const draft = readStagedComposerFrame(current, matchesEmptyInputWithStagedFooter, "❯ ");
      if (draft === undefined) return claudeEmptyInputFrame(terminal) ? "empty" : "unknown";
      if (draft === priorDraft) return "changed";
      const content = draft.slice(2);
      const match = /^\[Pasted text #[1-9]\d* \+(\d+) lines?\]$/u.exec(content);
      if (!match) return content === payload ? "same" : "changed";
      if (canIdentifyPill && pill === undefined && beganEmpty && match[1] === String(lineBreaks))
        pill = content;
      return content === pill ? "same" : "changed";
    },
  };
}

export function createClaudeRecoveryComposer(terminal: ElwoodTerminal) {
  return {
    prepareStaged: () => () => claudeInputStaged(terminal),
    captureStagedEnter: (payload: string) => captureStagedEnter(terminal, payload),
    emptyFrame: () => claudeEmptyInputFrame(terminal),
    workingEmptyFrame: () => claudeWorkingEmptyInputFrame(terminal),
  };
}

/** Codex recovery matches sanitized text or images only within the live idle composer (PRD §5.3). */
import { imageChipCount } from "../../core/images/chip-wait.ts";
import {
  readCandidateComposerFrame,
  readStagedComposerFrame,
  readStagedWhitespace,
} from "../../core/input/staged-composer.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { codexScreenFactTable } from "../screen-table.ts";
import { codexDefaultPlaceholder } from "./clearance.ts";
import { codexEmptyInputFrame, codexEmptyInputMatcherFor } from "./empty-input.ts";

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
function hasStagedComposer(terminal: ElwoodTerminal): boolean {
  const current = readCandidateComposerFrame(terminal, codexScreenFactTable, true);
  const matcher = codexEmptyInputMatcherFor(terminal);
  return ["›", "»"].some((prefix) => {
    const empty = `${prefix} ${codexDefaultPlaceholder}`;
    return Boolean(
      readStagedComposerFrame(current, matcher, empty) ||
        readStagedWhitespace(current, matcher, empty),
    );
  });
}

export function createCodexRecoveryComposer(terminal: ElwoodTerminal) {
  return {
    prepareStaged: (payload: string) => prepareCodexStaged(terminal, payload),
    emptyFrame: () => codexEmptyInputFrame(terminal),
    stagedFrame: () => hasStagedComposer(terminal),
  };
}

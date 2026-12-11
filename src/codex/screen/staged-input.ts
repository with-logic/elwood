/** Codex staged-draft evidence for initial writes and idle recovery (PRD §5.3, C-API-56). */
import { imageChipCount } from "../../core/images/chip-wait.ts";
import {
  readCandidateComposerFrame,
  readStagedComposerFrame,
  readStagedWhitespace,
} from "../../core/input/staged-composer.ts";
import { readScreenFacts } from "../../core/screen-facts.ts";
import {
  cachedLiveSnapshot,
  captureNativePaintGeneration,
  settledPtySnapshot,
} from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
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

/** Read only the caret-owned draft so spinner or transcript changes cannot establish a paste. */
function readComposerDraft(terminal: ElwoodTerminal): string | undefined {
  const current = readCandidateComposerFrame(terminal, codexScreenFactTable, true);
  if (!current) return undefined;
  const matcher = codexEmptyInputMatcherFor(terminal);
  for (const prefix of ["›", "»"]) {
    const empty = `${prefix} ${codexDefaultPlaceholder}`;
    if (readStagedWhitespace(current, matcher, empty)) return " ".repeat(current.frame.cursorX);
    const draft = readStagedComposerFrame(current, matcher, empty);
    if (draft !== undefined) return draft;
  }
  return undefined;
}

export function createCodexNativeComposerInput(terminal: ElwoodTerminal) {
  return {
    prepareStaged: (payload: string) => prepareCodexStaged(terminal, payload),
    emptyFrame: () => codexEmptyInputFrame(terminal),
    stagedFrame: () => readComposerDraft(terminal) !== undefined,
    prepareWorkingDraft: (payload: string) => {
      const { facts } = readScreenFacts(codexScreenFactTable, {
        text: cachedLiveSnapshot(terminal).text,
        title: terminal.title,
      });
      if (!facts.working_visible) return undefined;
      const before = readComposerDraft(terminal);
      const hasText = payload !== "";
      if (!hasText && before === undefined) return undefined;
      const nativePaint = captureNativePaintGeneration(terminal);
      let evaluated: TerminalSnapshot | undefined;
      let staged = false;
      return () => {
        const frame = settledPtySnapshot(terminal);
        if (!frame || (hasText && nativePaint() === undefined)) return false;
        if (frame !== evaluated) {
          evaluated = frame;
          const draft = readComposerDraft(terminal);
          // Image-only guidance starts with a verified chip before its empty text paste.
          staged = draft !== undefined && (hasText ? draft !== before : draft === before);
        }
        return staged;
      };
    },
  };
}

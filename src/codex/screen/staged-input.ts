/** Codex working draft evidence and idle recovery (PRD §5.3, C-API-56). */
import { createVerifiedImageCountReader } from "../../core/images/verified-count.ts";
import { emptyInputFrame } from "../../core/input/empty-frame.ts";
import {
  readCandidateComposerFrame,
  readStagedComposerFrame,
  readStagedWhitespace,
} from "../../core/input/staged-composer.ts";
import { createFrameFactReader, type FrameFactReader } from "../../core/screen-facts.ts";
import { stagedInputText } from "../../runtime/session/session-input.ts";
import {
  cachedLiveSnapshot,
  captureNativePaintGeneration,
  ptyDrawnCols,
  settledPtySnapshot,
} from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { codexScreenFactTable } from "../screen-table.ts";
import { codexDefaultPlaceholder, codexPlaceholders } from "./clearance.ts";
import { displayColumns } from "./display-columns.ts";
import { codexEmptyInputFrame, codexEmptyInputMatcherFor } from "./empty-input.ts";
import { codexDraftQueueShortcut, normalizeCodexFooterRow } from "./footer.ts";
import { classifyLiveInputComposer } from "./live-input/composer.ts";
import { pastedContentMarker, renderedPasteMarker } from "./live-input/explicit-draft.ts";
import { matchesCapturedDraft, verifiedDraft } from "./live-input/multiline.ts";
import { preparePromptQueue } from "./live-input/queue.ts";
import { prepareCodexStaged } from "./live-input/staged-idle.ts";

const allowSingleSpaceBlankRows = true;

export const codexInputStaged = (terminal: ElwoodTerminal, payload: string): boolean =>
  prepareCodexStaged(terminal, payload)();

/** Read only the caret-owned draft so spinner or transcript changes cannot establish a paste. */
function readComposerDraftEvidence(
  terminal: ElwoodTerminal,
  readFacts: FrameFactReader,
  matcher: ReturnType<typeof codexEmptyInputMatcherFor>,
  acceptWorking = true,
): string | undefined {
  const observed = readCandidateComposerFrame(
    terminal,
    codexScreenFactTable,
    acceptWorking,
    readFacts,
  );
  if (!observed) return undefined;
  const current = lastPaintedDraftRow(observed, ptyDrawnCols(terminal));
  for (const prefix of ["›", "»"]) {
    const empty = `${prefix} ${codexDefaultPlaceholder}`;
    // A one-space draft advances the empty caret from column 2 to column 3.
    if (readStagedWhitespace(current, matcher, empty)) return " ".repeat(current.frame.cursorX);
    const draft = readStagedComposerFrame(current, matcher, empty, allowSingleSpaceBlankRows);
    if (draft !== undefined) return draft;
  }
  return undefined;
}

/** At the right edge Codex can wrap the draft's caret onto a blank continuation row. */
function lastPaintedDraftRow(
  current: NonNullable<ReturnType<typeof readCandidateComposerFrame>>,
  cols: number,
) {
  const { frame, cursorRow, cursorLine } = current;
  if (frame.cursorX !== 2 || cursorLine.trim() !== "" || cursorRow === 0) return current;
  const previous = frame.lines[cursorRow - 1]!;
  if (displayColumns(previous.trimEnd()) < cols - 1) return current;
  if (
    !frame.lines
      .slice(cursorRow + 1)
      .some((row) => codexDraftQueueShortcut(normalizeCodexFooterRow(row)))
  )
    return current;
  return { frame, cursorRow: cursorRow - 1, cursorLine: previous };
}

function liveComposerMatcher(terminal: ElwoodTerminal, staged: boolean, warnFooter: () => void) {
  return (rows: readonly string[], cursorRow: number) => {
    const proof = classifyLiveInputComposer(
      rows,
      { cursorRow, cols: ptyDrawnCols(terminal) },
      staged,
      terminal.title,
    );
    if (proof === "extended") warnFooter();
    return proof !== undefined;
  };
}

/** A placeholder becomes draft evidence once its caret reaches the end of the pasted text. */
function placeholderDraftVisible(
  terminal: ElwoodTerminal,
  payload: string,
  readFacts: FrameFactReader,
  matchesComposer: ReturnType<typeof liveComposerMatcher>,
): boolean {
  const current = readCandidateComposerFrame(terminal, codexScreenFactTable, true, readFacts);
  return (
    current !== undefined &&
    current.frame.cursorX === 2 + displayColumns(payload) &&
    current.cursorLine.slice(2).trimEnd() === payload &&
    matchesComposer(current.frame.lines, current.cursorRow)
  );
}

export function createCodexNativeComposerInput(terminal: ElwoodTerminal, warnFooter: () => void) {
  const readFacts = createFrameFactReader(codexScreenFactTable);
  const stagedMatcher = liveComposerMatcher(terminal, true, warnFooter);
  const emptyMatcher = liveComposerMatcher(terminal, false, warnFooter);
  let lastFrame: TerminalSnapshot | undefined;
  let evidence: string | undefined;
  const readDraftRows = () => {
    const frame = settledPtySnapshot(terminal);
    if (frame !== lastFrame) {
      lastFrame = frame;
      evidence = frame && readComposerDraftEvidence(terminal, readFacts, stagedMatcher);
    }
    return evidence;
  };
  const readDraftEvidence = (payload?: string) =>
    verifiedDraft(readDraftRows(), payload, ptyDrawnCols(terminal));
  const emptyFrame = () => codexEmptyInputFrame(terminal);
  const workingEmptyFrame = () => emptyInputFrame(terminal, emptyMatcher);
  const matchesVisibleDraft = (payload: string, marker: string | undefined) =>
    matchesCapturedDraft(readDraftRows(), payload, ptyDrawnCols(terminal), marker);
  const idleMatcher = codexEmptyInputMatcherFor(terminal);
  const matchesIdleDraft = (payload: string) => {
    const draft = readComposerDraftEvidence(terminal, readFacts, idleMatcher, false);
    return matchesCapturedDraft(draft, payload, ptyDrawnCols(terminal));
  };
  return {
    prepareUncheckedDraft: (payload: string) => {
      if (
        !(
          settledPtySnapshot(terminal) &&
          readCandidateComposerFrame(terminal, codexScreenFactTable, false, readFacts)
        )
      )
        return undefined;
      // Long pastes use Codex's bounded chip text. Retain no copy of their body.
      const marker = (payload.length > 1_000 && pastedContentMarker(payload)) || undefined;
      const expected = marker ?? payload;
      return {
        marker,
        matches: () => settledPtySnapshot(terminal) !== undefined && matchesIdleDraft(expected),
      };
    },
    draftText: (payload: string) => {
      const isImageOnlyStage = stagedInputText(terminal) === "";
      if (!(isImageOnlyStage && /[\r\n]/.test(payload))) return payload;
      const chips = readDraftEvidence()?.slice(2).trimEnd();
      return chips && /^\[Image #\d+\](?: *\[Image #\d+\])*$/.test(chips)
        ? `${chips} ${payload}`
        : payload;
    },
    prepareStaged: (payload: string) => prepareCodexStaged(terminal, payload),
    emptyFrame,
    workingEmptyFrame,
    imageChipCount: createVerifiedImageCountReader(
      terminal,
      emptyFrame,
      workingEmptyFrame,
      readDraftEvidence,
    ),
    stagedFrame: () => readDraftEvidence() !== undefined,
    stagedFrameWithPayload: (payload: string) => readDraftEvidence(payload) !== undefined,
    matchesVisibleDraft,
    renderedPasteMarker,
    queuePrompt: (payload: string) =>
      preparePromptQueue(
        terminal,
        payload,
        readFacts,
        readDraftRows,
        workingEmptyFrame,
        () => !/^\[Pasted Content \d+ chars\]$/.test(payload) && matchesIdleDraft(payload),
      ),
    prepareWorkingDraft: (payload: string) => {
      const { facts } = readFacts({
        text: cachedLiveSnapshot(terminal).text,
        title: terminal.title,
      });
      if (!facts.working_visible) return undefined;
      const before = readDraftEvidence();
      const hasText = payload !== "";
      const isPlaceholder = codexPlaceholders.has(payload);
      if (!hasText && before === undefined) return undefined;
      const nativePaint = captureNativePaintGeneration(terminal);
      return () => {
        if (hasText && nativePaint() === undefined) return false;
        const draft = readDraftEvidence(payload);
        // Image-only guidance starts with a verified chip before its empty text paste.
        if (draft !== undefined) return hasText ? draft !== before : draft === before;
        return (
          isPlaceholder && placeholderDraftVisible(terminal, payload, readFacts, stagedMatcher)
        );
      };
    },
  };
}

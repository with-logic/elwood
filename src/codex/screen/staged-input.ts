/** Codex working draft evidence and idle recovery (PRD §5.3, C-API-56). */
import { countVisiblePromptChips } from "../../core/images/chip-wait.ts";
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
import { classifyLiveInputComposer, liveQueueShortcut } from "./live-input/composer.ts";
import { hasSingleSpaceRow, verifiedDraft } from "./live-input/multiline.ts";

/** Codex draws each blank draft line as one space; `verifiedDraft` then checks the whole paste. */
const allowSingleSpaceBlankRows = true;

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
    const draft = verifiedDraft(
      readStagedComposerFrame(current, matchesEmptyInput, placeholder, allowSingleSpaceBlankRows),
      payload,
      ptyDrawnCols(terminal),
    );
    if (draft === undefined) return false;
    if (hasSingleSpaceRow(draft) || countVisiblePromptChips(draft) > 0) return true;
    // Derive only after a live draft exists; retain only for this recovery sequence.
    lastLine ??= normalizedLastLine(payload);
    return lastLine.length > 0 && draft.slice(2).replace(/\s+/gu, " ").includes(lastLine);
  };
}

function normalizedLastLine(payload: string): string {
  const trimmed = payload.trim();
  const start = Math.max(trimmed.lastIndexOf("\r"), trimmed.lastIndexOf("\n")) + 1;
  return trimmed.slice(start).trim().replace(/\s+/gu, " ");
}

/** Read only the caret-owned draft so spinner or transcript changes cannot establish a paste. */
function readComposerDraftEvidence(
  terminal: ElwoodTerminal,
  readFacts: FrameFactReader,
  matcher: ReturnType<typeof codexEmptyInputMatcherFor>,
): string | undefined {
  const observed = readCandidateComposerFrame(terminal, codexScreenFactTable, true, readFacts);
  if (!observed) return undefined;
  const current = lastPaintedDraftRow(observed, ptyDrawnCols(terminal));
  for (const prefix of ["›", "»"]) {
    const empty = `${prefix} ${codexDefaultPlaceholder}`;
    // An empty caret sits at column 2. A one-space draft advances it to column 3.
    // Use that position as a comparison token when there is no visible text.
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
  // The composer leaves one terminal column at the right edge.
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

/** Share the working draft observed by the target check and the first physical Enter. */
export function createCodexNativeComposerInput(terminal: ElwoodTerminal, warnFooter: () => void) {
  const readFacts = createFrameFactReader(codexScreenFactTable);
  const stagedMatcher = liveComposerMatcher(terminal, true, warnFooter);
  const emptyMatcher = liveComposerMatcher(terminal, false, warnFooter);
  let lastFrame: TerminalSnapshot | undefined;
  let evidence: string | undefined;
  const readDraftEvidence = (payload?: string) => {
    const frame = settledPtySnapshot(terminal);
    if (frame !== lastFrame) {
      lastFrame = frame;
      evidence = frame && readComposerDraftEvidence(terminal, readFacts, stagedMatcher);
    }
    return verifiedDraft(evidence, payload, ptyDrawnCols(terminal));
  };
  const emptyFrame = () => codexEmptyInputFrame(terminal);
  const workingEmptyFrame = () => emptyInputFrame(terminal, emptyMatcher);
  return {
    draftText: (payload: string) => {
      // Attached chips with no text yet stage "", unlike no staged input at all.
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
    queuePrompt: (payload: string) => {
      const draft = readDraftEvidence(payload);
      if (draft === undefined) return undefined;
      const frame = lastFrame!; // Draft evidence belongs to the cached settled frame.
      const { facts } = readFacts({ text: frame.text, title: terminal.title });
      if (!(facts.working_visible && liveQueueShortcut(frame.lines, frame.cursorY)))
        return undefined;
      return () => readDraftEvidence(payload) === draft;
    },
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

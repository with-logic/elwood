/** Idle Codex staged-draft evidence for Enter recovery (PRD §5.3, C-API-31). */
import { countVisiblePromptChips } from "../../../core/images/chip-wait.ts";
import {
  readCandidateComposerFrame,
  readStagedComposerFrame,
  readStagedWhitespace,
} from "../../../core/input/staged-composer.ts";
import { ptyDrawnCols } from "../../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../../terminal/headless.ts";
import { codexScreenFactTable } from "../../screen-table.ts";
import { codexDefaultPlaceholder } from "../clearance.ts";
import { codexEmptyInputMatcherFor } from "../empty-input.ts";
import { hasSingleSpaceRow, verifiedDraft } from "./multiline.ts";

export function prepareCodexStaged(terminal: ElwoodTerminal, payload: string): () => boolean {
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
      readStagedComposerFrame(current, matchesEmptyInput, placeholder, true),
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

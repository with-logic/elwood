/** Read live queue submission evidence without retaining answer text (PRD §4, §5.10). */

import { digestPrompt } from "../../core/input/prompt-digest.ts";
import type { QuestionFrame } from "../../core/questions/adapter.ts";
import { normalizedScreenText } from "../../core/screen-text.ts";
import { codexComposerRow, composerRowStart } from "../screen/clearance.ts";
import { codexWorkingScreen } from "../screen/working.ts";
import { questionHeader, queuedPanelHeader } from "./chrome.ts";

const pendingHeader = "• messages to be submitted after next tool call";
// The whole header, which a pane narrower than it wraps onto indented rows.
const pendingHeaderText = `${pendingHeader} (press esc to interrupt and send immediately)`;
const pendingPromptPrefix = "  ↳ > ";
// A pending message's first row starts with `↳`; its later rows are indented four spaces.
const pendingMessageRow = /^(?: {2}↳ | {4})/;
const blank = (row: string) => row.trim() === "";

/** The fragment reader already verified the column-zero bullet and can see an incomplete hint. */
function startsPendingHeader(line: string): boolean {
  const title = normalizedScreenText(line);
  return title === pendingHeader || title.startsWith(`${pendingHeader} `);
}

/** A header or item between Working and the composer can survive a partial redraw. */
export function nativePendingPanelFragment(rows: readonly string[]): boolean {
  return rows.some(
    (row) =>
      pendingMessageRow.test(row) ||
      (/^(?:• | {2})\S/.test(row) &&
        ` ${pendingHeaderText}`.includes(` ${normalizedScreenText(row)}`)),
  );
}

/** Identify only the native pending block, without retaining its text. */
export function nativePendingPanelIdentity(rows: readonly string[]): string | undefined {
  const body = nativePendingPanelRows(rows);
  return body && digestPrompt(body.join("\n"));
}

export function nativePendingPanelRows(rows: readonly string[]): readonly string[] | undefined {
  const working = rows.findLastIndex((row) => codexWorkingScreen.test(row));
  if (working < 0) return undefined;
  const body = pendingBody(rows.slice(working + 1));
  if (!body) return undefined;
  const end = body.findIndex((row) => !inPendingBody(row));
  return body.slice(0, end < 0 ? body.length : end).filter((row) => !blank(row));
}

/** Body rows after the complete native header, including its two-column continuations. */
function pendingBody(rows: readonly string[]): readonly string[] | undefined {
  let index = rows.findIndex((row) => !blank(row));
  if (index < 0 || !rows[index]!.startsWith("• ")) return undefined;
  let header = normalizedScreenText(rows[index++]!);
  while (header !== pendingHeaderText) {
    const next = rows[index++];
    if (!(pendingHeaderText.startsWith(`${header} `) && next && /^ {2}\S/.test(next))) {
      return undefined;
    }
    header += ` ${normalizedScreenText(next)}`;
  }
  return rows[index]?.startsWith("  ↳ ") ? rows.slice(index) : undefined;
}

function inPendingBody(row: string): boolean {
  return blank(row) || pendingMessageRow.test(row);
}

/** The messages list shares its heading with the question editor. Its own edit
 * hint, item rows and following composer distinguish the two native surfaces. */
export function queuedMessageList(lines: readonly string[], cols: number) {
  const working = lines.findLastIndex((line) => codexWorkingScreen.test(line));
  const composer = lines.findLastIndex((line) => composerRowStart.test(line));
  if (working < 0 || composer <= working) return undefined;
  const start = lines.lastIndexOf(queuedPanelHeader, composer - 1);
  if (start <= working) return undefined;
  const body = lines.slice(start + 1, composer);
  const end = body.findLastIndex((line) => line.trimEnd() === "    ⇧← edit last queued message");
  if (end <= 0 || !/^ {2}↳ \S/.test(body[0]!) || !body.slice(0, end).every(inPendingBody))
    return undefined;
  return body
    .slice(end + 1)
    .every((line) => blank(line) || (/^─+$/.test(line) && line.length === cols))
    ? { start, rows: body.slice(0, end) }
    : undefined;
}

/** A bounded panel can establish that occurrences disappeared as well as that new ones appeared. */
export type PendingPanelObservation = {
  readonly prompts: readonly string[];
  readonly isPendingRegionComplete: boolean;
};

function panelEndsAt(rows: readonly string[], cols: number, queuedPanelVisible: boolean): boolean {
  if (queuedPanelVisible && rows[0]?.trimEnd() === queuedPanelHeader) {
    // Both the editor and badge readers verify the last queued header in the frame.
    return rows.findLastIndex((row) => row.trim() === queuedPanelHeader) === 0;
  }
  return composerRowStart.test(rows[0] ?? "") && codexComposerRow(rows, false, cols) === 0;
}

/** A blank row separates each item title from its four-space-indented answer.
 * A title alone, even with the rest of the panel still visible, can be mid-paint. */
function hasAnswerRow(body: readonly string[], titleRow: number): boolean {
  return (
    titleRow + 2 < body.length &&
    blank(body[titleRow + 1]!) &&
    /^ {4} *\S/.test(body[titleRow + 2]!)
  );
}

/** Read only the contiguous pending block directly beneath the latest working row. */
export function observeNativePendingPanel(
  frame: QuestionFrame,
  queuedPanelVisible: boolean,
): PendingPanelObservation {
  const prompts: string[] = [];
  const working = frame.lines.findLastIndex((line) => codexWorkingScreen.test(line));
  if (working < 0) return { prompts, isPendingRegionComplete: false };
  const rows = frame.lines.slice(working + 1);
  const body = pendingBody(rows);
  if (!body) {
    const next = rows.findIndex((row) => !blank(row));
    return {
      prompts,
      isPendingRegionComplete:
        next >= 0 && panelEndsAt(rows.slice(next), frame.cols, queuedPanelVisible),
    };
  }
  let index = 0;
  let completeItems = true;
  for (; index < body.length; index++) {
    const row = body[index]!;
    if (!inPendingBody(row)) break;
    if (row.startsWith("  ↳ ")) {
      const title =
        row.startsWith(pendingPromptPrefix) && row.slice(pendingPromptPrefix.length).trimEnd();
      if (title && hasAnswerRow(body, index)) prompts.push(title);
      else completeItems = false;
    }
  }
  return {
    prompts,
    isPendingRegionComplete:
      completeItems && panelEndsAt(body.slice(index), frame.cols, queuedPanelVisible),
  };
}

/** Ignore contiguous indented assistant quotations; a blank or unindented row ends that history. */
export function nativeQuestionFragment(frame: QuestionFrame): boolean {
  const messages = queuedMessageList(frame.lines, frame.cols);
  const history = frame.lines.findLastIndex(
    (line) =>
      line.startsWith("• ") &&
      line !== queuedPanelHeader &&
      !startsPendingHeader(line) &&
      !codexWorkingScreen.test(line),
  );
  // Match the composer's bounded assistant-quotation convention: only contiguous
  // indented body rows are history; a blank row restores native-panel detection.
  // Unlike the composer, a `? ` question cell does not start that history: rows under it that
  // read as panel chrome keep input held, the safe answer here.
  let quoted = history >= 0;
  for (let at = history + 1; at < frame.lines.length; at++) {
    const line = frame.lines[at]!;
    if (quoted && /^ {2,}\S/.test(line)) continue;
    quoted = false;
    if ((line.trim() === queuedPanelHeader && at !== messages?.start) || questionHeader.test(line))
      return true;
  }
  return false;
}

/**
 * Whether the rows between the working row and a queued panel are blank or Codex's block of
 * messages it has not submitted yet. Codex 0.172 draws that block right after a queued answer,
 * until it submits the answer, with the hidden cursor still parked on the working row above.
 */
export function blankOrPendingMessages(rows: readonly string[]): boolean {
  return rows.every(blank) || pendingBody(rows)?.every(inPendingBody) === true;
}

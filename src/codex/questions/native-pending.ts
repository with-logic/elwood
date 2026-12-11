/** Read live queue submission evidence without retaining answer text (PRD §4, §5.10). */
import type { QuestionFrame } from "../../core/questions/adapter.ts";
import { normalizedScreenText } from "../../core/screen-text.ts";
import { codexWorkingScreen } from "../screen/working.ts";
import { questionHeader, queuedPanelHeader } from "./chrome.ts";

const pendingHeader = "• messages to be submitted after next tool call";
// The whole header, which a pane narrower than it wraps onto indented rows.
const pendingHeaderText = `${pendingHeader} (press esc to interrupt and send immediately)`;
const pendingPromptPrefix = "  ↳ > ";
// A pending message's first row starts with `↳`; its later rows are indented four spaces.
const pendingMessageRow = /^(?: {2}↳ | {4})/;
const blank = (row: string) => row.trim() === "";

/** The bullet belongs in column zero. The first line can end partway through the hint. */
function startsPendingHeader(line: string): boolean {
  if (!line.startsWith("• ")) return false;
  const title = normalizedScreenText(line);
  return title === pendingHeader || title.startsWith(`${pendingHeader} `);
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

/** Only Codex's contiguous pending block directly beneath the latest working row owns titles. */
export function nativePendingPrompts(frame: QuestionFrame): readonly string[] {
  const working = frame.lines.findLastIndex((line) => codexWorkingScreen.test(line));
  if (working < 0) return [];
  const prompts: string[] = [];
  for (const row of pendingBody(frame.lines.slice(working + 1)) ?? []) {
    if (!inPendingBody(row)) break;
    if (row.startsWith(pendingPromptPrefix))
      prompts.push(row.slice(pendingPromptPrefix.length).trimEnd());
  }
  return prompts;
}

/** Ignore contiguous indented assistant quotations; a blank or unindented row ends that history. */
export function nativeQuestionFragment(frame: QuestionFrame): boolean {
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
  for (const line of frame.lines.slice(history + 1)) {
    if (quoted && /^ {2,}\S/.test(line)) continue;
    quoted = false;
    if (line.trim() === queuedPanelHeader || questionHeader.test(line)) return true;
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

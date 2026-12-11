/**
 * Recognizes Claude model/effort switch dialogs and their selected action row.
 * Implements PRD §5.3, C-API-24, and C-ATTN-04.
 */

import { replyRow } from "../core/models/dialog-region.ts";
import { type ClaudeReasoningEffort, claudeReasoningEfforts } from "../core/reasoning-effort.ts";
import { normalizedScreenText } from "../core/screen-text.ts";
import {
  type ClaudeSwitchSubject,
  quotesTheTitle,
  switchHookInView,
  switchSubject,
} from "./models/switch-title.ts";

type SwitchOption = {
  readonly affirmative: boolean;
  readonly selected: boolean;
};

type SwitchDialogRegion = {
  readonly subject: ClaudeSwitchSubject;
  readonly hookRequested: boolean;
  readonly text: string;
};

export type ClaudeSwitchConfirmation = {
  readonly affirmativeIndex: number;
  readonly selectedIndex: number;
  readonly kind: ReturnType<typeof classifySwitchCopy>;
};

const optionPattern = /^\s*([❯›])?\s*(?:\d+[.)]\s*)?(Yes,\s*switch\s+to\b.*|No,\s*go\s+back)\s*$/i;

/**
 * The rows of the dialog's own action block: the LAST run of consecutive action rows.
 * Claude renders `Yes, switch to …` and `No, go back` adjacent, so a staged composer line
 * that reads like an action is separated from the quoted pair by the warning's prose and
 * forms its own run. Taking the final run means a draft BELOW a quoted warning yields one
 * option, which is not a Yes/No set, so the caller declines to drive it.
 *
 * Blank rows do not end a run: the terminal pads the screen below the real options, and
 * treating that padding as a boundary would discard the dialog's own block entirely.
 */
function actionBlock(region: readonly string[]): readonly string[] {
  let block: string[] = [];
  let current: string[] = [];
  for (const line of region) {
    if (optionPattern.test(line)) {
      current.push(line);
      continue;
    }
    if (line.trim() === "") continue;
    if (current.length > 0) block = current;
    current = [];
  }
  return current.length > 0 ? current : block;
}
/** Returns a dialog only when its title and complete Yes/No action set render. */
export function parseClaudeSwitchConfirmation(text: string): ClaudeSwitchConfirmation | undefined {
  const dialog = switchDialogRegion(text);
  if (dialog === undefined || isClaudeIdleComposer(dialog.text)) return undefined;
  const options = switchOptions(dialog.text);
  const affirmativeIndex = options.findIndex((option) => option.affirmative);
  const declineIndex = options.findIndex((option) => !option.affirmative);
  if (affirmativeIndex < 0 || declineIndex < 0) return undefined;
  return {
    affirmativeIndex,
    selectedIndex: options.findIndex((option) => option.selected),
    kind: classifySwitchCopy(dialog),
  };
}

/** The affirmative action in a verified effort warning can disagree with the explanatory copy. */
export function affirmativeCacheEffort(text: string): ClaudeReasoningEffort | undefined {
  const dialog = switchDialogRegion(text);
  if (dialog?.subject !== "effort level") return;
  const labels = actionBlock(dialog.text.split("\n"))
    .slice(-2)
    .map((row) => normalizedScreenText(optionPattern.exec(row)![2]!));
  return claudeReasoningEfforts.find((level) => labels.includes(`yes, switch to ${level}`));
}

/** True for built-in and hook-requested model/effort switch confirmations. */
export function isClaudeSwitchConfirmation(text: string): boolean {
  return parseClaudeSwitchConfirmation(text) !== undefined;
}

/**
 * A switch title opening the bottom-most region, even before its copy and options
 * paint. Claude 2.1.274 renders one such frame between the picker and the warning.
 * It cannot yet be told from a hook confirmation, so it is held on and never answered.
 */
export function isClaudeSwitchShell(text: string): boolean {
  const lines = text.split("\n");
  const title = lines.findLastIndex((line) => switchSubject(line) !== undefined);
  if (title < 0 || quotesTheTitle(lines, title)) return false;
  const below = lines.slice(title + 1);
  // The shell is NOT a picker: no numbered rows of its own and no closing hint row yet, so
  // the picker grammar cannot judge it. Two things must hold instead.
  //
  // Nothing foreign below: a reply row, or a caret row that is neither one of the shell's
  // own action rows nor a leftover PICKER row, means this title is transcript rather than
  // the dialog that replaced the composer. Claude paints the warning OVER the picker, so
  // the stale rows it has not yet cleared are still part of the frame.
  const foreign = (line: string): boolean =>
    replyRow.test(line) ||
    (caretRow.test(line) && !optionPattern.test(line) && !pickerRow.test(line));
  if (below.some(foreign)) return false;
  // A hook's confirmation wears the same shell, but once its reason has painted the dialog
  // is identifiable and belongs to the human: never hold it as a stage of our own switch.
  if (switchHookInView(lines, title)) return false;
  // And the shell must actually be a SHELL: its own copy has begun to paint. A bare title
  // with nothing under it is a transcript fragment merely quoting the question.
  return below.some((line) => line.trim() !== "" && !pickerRow.test(line));
}

const caretRow = /^\s*[❯›]/;
/** A leftover picker row (description column) the warning has painted over but not cleared. */
const pickerRow = /^\s*[❯›]?\s*\d+\.\s+.+?\s{2,}\S/;

/** The idle Claude composer, excluding dialog action rows with a caret. */
export function isClaudeIdleComposer(text: string): boolean {
  return /^\s*[❯›]\s*$/m.test(text);
}

function switchDialogRegion(text: string): SwitchDialogRegion | undefined {
  const lines = text.split("\n");
  let latest:
    | { readonly index: number; readonly subject: SwitchDialogRegion["subject"] }
    | undefined;
  for (const [index, line] of lines.entries()) {
    const subject = switchSubject(line);
    if (subject !== undefined) latest = { index, subject };
  }
  if (latest === undefined) return undefined;
  // A live dialog replaces the composer, so the transcript above it always ends in the
  // separator Claude draws (a rule, or the blank line before it). A title sitting DIRECTLY
  // under an agent reply row is prose the reply is quoting, and the "options" below it are
  // that quote plus whatever the user has since staged.
  if (quotesTheTitle(lines, latest.index)) return undefined;
  const region = lines.slice(latest.index);
  const lastOption = region.findLastIndex((line) => optionPattern.test(line));
  // A later dialog can lack a switch title. Its question/options must not inherit
  // the earlier cache warning's authority merely because they share a viewport.
  const footer =
    /^\s*(?:Enter to confirm|Esc to cancel)(?:\s*[·•]\s*(?:Enter to confirm|Esc to cancel))*\s*$/i;
  if (region.slice(lastOption + 1).some((line) => line.trim() !== "" && !footer.test(line))) {
    return undefined;
  }
  return {
    subject: latest.subject,
    text: region.join("\n"),
    hookRequested: switchHookInView(lines, latest.index),
  };
}

function switchOptions(text: string): readonly SwitchOption[] {
  // Only the dialog's own CONTIGUOUS action block counts, so a staged composer row that
  // reads like an action cannot pair up with an option quoted elsewhere in the viewport.
  const options = actionBlock(text.split("\n")).map((line) => {
    const match = optionPattern.exec(line) as RegExpExecArray;
    return { affirmative: /^Yes,/i.test(match[2] as string), selected: match[1] !== undefined };
  });
  return options.slice(-2);
}

function classifySwitchCopy(dialog: SwitchDialogRegion) {
  if (dialog.hookRequested) return "hook_requested";
  // The options may contain a model name (including punctuation). They cannot
  // complete a half-painted sentence or supply any of the warning's own copy.
  const lines = dialog.text.split("\n");
  const firstOption = lines.findIndex((line) => optionPattern.test(line));
  const copy = normalizedScreenText(lines.slice(1, firstOption).join(" "));
  const checks = [
    ["missing_cost", /^your next response will be slower and use more tokens\b/],
    [
      "missing_subject",
      new RegExp(`\\bthis conversation is cached for the current ${dialog.subject}\\. `),
    ],
    ["missing_reread", /\bmeans the full history gets re-read(?: [^.]+)?\.$/],
  ] as const;
  return checks.find(([, pattern]) => !pattern.test(copy))?.[0] ?? "cache_warning";
}

/**
 * Parses one active terminal dialog before matching the trust allowlist.
 * Implements PRD §5.4 and C-TRUST-01; native copy is validated separately per prompt.
 */

import { matchesFooter } from "../footer-text.ts";
import {
  cursorOptionRows,
  nonOptionText,
  type SelectableOption,
  selectableOptions,
} from "../terminal-options.ts";
import { type GateFooter, gateFooters } from "./options.ts";

const headerStart =
  /^(?:Do you|Quick safety|Is this|Load this|Trust the|Trust this|New MCP|WARNING:|Claude Code running|Hooks need)/i;
const numberedRow = /^\s*[❯›>]?\s*\d+[.)]\s*\S/;
const footerRow =
  /^\s*(?:(?:Enter to confirm|Esc to cancel)(?:\s*[·•]\s*(?:Enter to confirm|Esc to cancel))*|Press enter to (?:continue|confirm or esc to (?:cancel|go back))|enter continue · esc quit)\s*$/i;
// Native Codex's location prelude begins with >; conversation/composer rows do too.
const conversationRow =
  /^\s*(?:[●•]|[❯›»](?!\s*\d+[.)])|>(?!\s+You are in (?:\/|[A-Z]:[\\/]))(?!\s*\d+[.)])|(?:user|assistant)\s*:)/i;

export type TrustDialog = {
  readonly header: string;
  /**
   * The header's rows, trimmed, blank rows kept as `""`: the structure `header` folds away,
   * which a prompt can check where text the folder chose shares its copy.
   */
  readonly rows: readonly string[];
  readonly options: readonly SelectableOption[];
  /**
   * The gate-bound footer ending the dialog (`gateFooters`), which only the allowlisted
   * gate that names it may accept. Unknown-gate holding never counts it as a footer.
   */
  readonly gateFooter?: GateFooter;
};

/** Parse the last standalone candidate once; never borrow an earlier candidate's options. */
export function parseTrustDialog(frame: string): TrustDialog | undefined {
  const candidate = parseTrustCandidates(frame)[0];
  return candidate?.validTail ? candidate.dialog : undefined;
}

type Candidate = {
  readonly headerRow: number;
  readonly dialog: TrustDialog;
  readonly validTail: boolean;
  /**
   * The frame ends in a generic native footer row (`footerRow`): the dialog finished
   * painting. A gate-bound footer (`TrustDialog.gateFooter`) never sets it.
   */
  readonly hasGenericFooter: boolean;
};

/**
 * A provenance-checked header may hold input even while its native body is incomplete.
 * Every standalone header region, bottom-most first. Only the bottom-most can be a
 * safe write target; an earlier one exists so that header-like text BELOW a known
 * gate cannot make the gate disappear from input holding (it fails closed instead).
 */
export function parseTrustCandidates(frame: string): readonly Candidate[] {
  const lines = frame.split("\n");
  const starts: number[] = [];
  // A cursor block's unselected rows carry no caret, so only the parsed bounds can
  // tell them from prose; numbered rows announce themselves and are tracked inline.
  const cursorBlock = cursorOptionRows(lines);
  let insideNumberedOption = false;
  for (const [row, line] of lines.entries()) {
    if (cursorBlock !== undefined && row >= cursorBlock.firstRow && row <= cursorBlock.lastRow)
      continue;
    if (numberedRow.test(line)) insideNumberedOption = true;
    else if (isSeparator(line)) insideNumberedOption = false;
    else if (
      !insideNumberedOption &&
      isTrustDialogHeader(line) &&
      !continuesProse(line, lines[row - 1])
    )
      starts.unshift(row);
  }
  return starts.flatMap((start, index) => {
    const candidate = candidateAt(lines, start);
    if (candidate === undefined) return [];
    return [index === 0 ? candidate : { ...candidate, validTail: false }];
  });
}

/** Native candidate copy, shared with positive composer safety; not an automation allowlist. */
export function isTrustDialogHeader(line: string): boolean {
  return headerStart.test(line.trim());
}

/** A native trust region cannot begin below a conversation row. */
export function hasTrustConversationBefore(lines: readonly string[], row: number): boolean {
  return lines.slice(0, row).some((line) => conversationRow.test(line));
}

function candidateAt(lines: readonly string[], start: number): Candidate | undefined {
  // Keep the provenance of a candidate when removing its prelude. Exact native
  // copy quoted below a conversation row is still conversation content.
  if (hasTrustConversationBefore(lines, start)) return undefined;
  const tail = lines.slice(start);
  const unknownTail = tail.some((line) => /^\s*(?:[●•]|(?:user|assistant)\s*:)/i.test(line));
  const lastRow = tail.findLastIndex((line) => line.trim() !== "");
  const gateFooter = gateFooters.find((footer) => matchesFooter(tail[lastRow], footer));
  // Set aside here: only the allowlisted gate whose `TrustPromptSpec.footers` names it accepts it.
  const body = gateFooter === undefined ? tail : tail.slice(0, lastRow);
  const text = tail.join("\n");
  const header = nonOptionText(text);
  const options = selectableOptions(text);
  // nonOptionText joins original rows with a space, preserving their lengths.
  // Replacing each newline by a space therefore gives the same boundary.
  let offset = 0;
  const optionStart = tail.findIndex((line) => {
    const afterHeader = offset > header.length;
    offset += line.length + 1;
    return afterHeader;
  });
  return {
    headerRow: start,
    dialog: {
      header: header.trim().replace(/\s+/g, " "),
      rows: (optionStart < 0 ? tail : tail.slice(0, optionStart)).map((line) => line.trim()),
      options,
      ...(gateFooter === undefined ? {} : { gateFooter }),
    },
    validTail:
      !unknownTail && (optionStart < 0 || validOptionTail(body.slice(optionStart), options)),
    hasGenericFooter: isGenericTrustDialogFooter(text.slice(text.trimEnd().lastIndexOf("\n") + 1)),
  };
}

/** Recognizes generic native footer copy on one row. Callers check its placement. */
export function isGenericTrustDialogFooter(line: string): boolean {
  return footerRow.test(line);
}

/**
 * Header words match in any case, so a row is told apart by what is above it: a row that starts
 * lowercase directly under prose, not under a blank or separator row, is that prose wrapped
 * (`trust these files.` at 70 columns; C-TRUST-02) and starts no dialog. Any other row with
 * header words, capitalized or not, may start one.
 */
function continuesProse(line: string, above: string | undefined): boolean {
  return /^\p{Ll}/u.test(line.trim()) && above !== undefined && !isSeparator(above);
}

function isSeparator(line: string): boolean {
  return line.trim() === "" || isGenericTrustDialogFooter(line) || /^[─━]{3}/.test(line.trim());
}

function validOptionTail(lines: readonly string[], options: readonly SelectableOption[]): boolean {
  let footer = false;
  for (const line of lines) {
    if (line.trim() === "") continue;
    if (isGenericTrustDialogFooter(line)) {
      footer = true;
      continue;
    }
    if (footer) return false;
    if (numberedRow.test(line)) continue;
    const label = line.trim().replace(/^[❯›]\s+/, "");
    if (!options.some((option) => option.style === "cursor" && option.label === label))
      return false;
  }
  return true;
}

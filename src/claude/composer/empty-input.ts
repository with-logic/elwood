/** Observe native empty Claude input without requiring an idle turn (PRD §5.3, C-API-56). */
import { isTrustDialogHeader } from "../../core/trust/dialog.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import { loginRenewalNotice } from "../login/notice.ts";
import { claudeNamedBorder, claudePlainRule } from "./border.ts";
import {
  claudeIdlePlaceholder,
  claudeQueuedMessagesText,
  readClaudeInputCursor,
} from "./cursor.ts";
import { claudeComposerFooter, claudeFooterOverflow, claudeWorkingFooter } from "./footer.ts";

/** Native empty-composer row shape. Callers verify native activity and dialogs. */
export const claudeComposerText = String.raw`❯(?:[ \t ]*|[ \t ]+${claudeIdlePlaceholder})`;
export const claudeComposerRow = new RegExp(String.raw`^\s*${claudeComposerText}\s*$`, "m");
/** Also Claude 2.1.332's empty composer while messages it queued during a turn wait to run. */
const claudeWorkingComposerRow = new RegExp(
  String.raw`^\s*(?:${claudeComposerText}|${claudeQueuedMessagesText})\s*$`,
);

/** Native traces show both labels clipped at eight and nine rows. */
const maxBannerlessRows = 9;
/** Native permission keys and hints use one leading space. Submitted prompts have none. */
const nativePermissionRow = /^ (?:❯ +\d+[.)] +\S|Esc to (?:cancel|reject)\b)/i;
export function claudeEmptyInputFrame(terminal: ElwoodTerminal) {
  const frame = readClaudeInputCursor(terminal)?.frame;
  if (!frame) return undefined;
  return claudeEmptyInputRows(frame.lines, frame.cursorY) || claudeFooterlessInput(terminal, frame)
    ? frame
    : undefined;
}

/** With a verified input cursor, the last visible row can prove the short composer. */
export function claudeFooterlessInput(terminal: ElwoodTerminal, frame: TerminalSnapshot): boolean {
  const { cols, rows, cursorY, lines } = frame;
  const composerAboveLastRow = cursorY >= 1 && cursorY === rows - 2;
  if (rows > maxBannerlessRows || !composerAboveLastRow) return false;
  if (!hasComposerFence(lines, cursorY, claudeComposerRow)) return false;
  const live = terminal.xterm.buffer.active;
  // The last cell proves the upper rule reaches the edge even with a wide-character name.
  const upperEdge = live
    .getLine(live.baseY + cursorY - 1)
    ?.getCell(cols - 1)
    ?.getChars();
  const upperRuleReachesEdge = upperEdge === "─" || upperEdge === "━";
  const lowerRuleReachesEdge = lines[cursorY + 1]!.length === cols;
  return upperRuleReachesEdge && lowerRuleReachesEdge && !lines.some(isPartialNativeGate);
}

/** A new gate may paint its header or selected option over a previous composer. */
function isPartialNativeGate(row: string): boolean {
  return nativePermissionRow.test(row) || (/^ ?\S/.test(row) && isTrustDialogHeader(row));
}

/**
 * Claude's empty composer while a turn runs, over its working footer, and also while it holds
 * the queued-messages placeholder (PRD §5.4, C-API-71).
 */
export function claudeWorkingEmptyInputFrame(terminal: ElwoodTerminal) {
  const frame = readClaudeInputCursor(terminal)?.frame;
  if (!frame) return undefined;
  const shape = { composer: claudeWorkingComposerRow, footer: claudeWorkingFooter };
  return emptyComposerRows(frame.lines, frame.cursorY, shape) ? frame : undefined;
}

/**
 * Whether the live rows show Claude's empty composer (PRD §5.3, §5.4; C-API-56).
 *
 * `cursorRow` is the native cursor index in these rows. That row must be the empty
 * `❯` composer, with the composer's top rule (plain, or labelled by a named session) at
 * `cursorRow - 1` and a plain bottom rule at `cursorRow + 1`.
 *
 * The footer is the row directly under the bottom rule, `cursorRow + 2`: a permission-mode
 * footer (`claudeComposerFooter`) or, when the caller passes `stagedFooter`, one of its
 * staged-input hint rows. That row is the composer's chrome. Without it, the row must be
 * blank or absent and the version banner must be visible somewhere in `rows`; a footer
 * further down never counts. Every non-blank row after it must be a footer item on its own
 * row (`claudeFooterOverflow`: a token count or effort level), the login-renewal notice, or
 * a `stagedFooter` row.
 */
export function claudeEmptyInputRows(
  rows: readonly string[],
  cursorRow: number,
  stagedFooter?: (row: string) => boolean,
): boolean {
  return emptyComposerRows(rows, cursorRow, { composer: claudeComposerRow, footer: stagedFooter });
}

/** The composer row shape, and the footer row accepted besides the idle one. */
type ComposerShape = {
  readonly composer: RegExp;
  readonly footer: ((row: string) => boolean) | undefined;
};

function hasComposerFence(
  rows: readonly string[],
  cursorRow: number,
  composerRow: RegExp,
): boolean {
  const composer = rows[cursorRow];
  if (!(composer?.startsWith("❯") && composerRow.test(composer))) return false;
  // A named session labels only the top rule; the rule below the composer stays plain.
  const topRule = rows[cursorRow - 1] ?? "";
  const hasComposerTopRule = claudePlainRule.test(topRule) || claudeNamedBorder.test(topRule);
  const hasPlainBottomRule = claudePlainRule.test(rows[cursorRow + 1] ?? "");
  return hasComposerTopRule && hasPlainBottomRule;
}

function emptyComposerRows(
  rows: readonly string[],
  cursorRow: number,
  { composer, footer: extraFooter }: ComposerShape,
): boolean {
  if (!hasComposerFence(rows, cursorRow, composer)) return false;
  const footer = rows[cursorRow + 2] ?? "";
  const footed = claudeComposerFooter(footer) || extraFooter?.(footer) === true;
  const bannered = footer.trim() === "" && rows.some((row) => /Claude Code v[\d.]+/.test(row));
  return (
    (footed || bannered) &&
    rows
      .slice(cursorRow + 3)
      .every(
        (row) =>
          row.trim() === "" ||
          claudeFooterOverflow(row) ||
          loginRenewalNotice.test(row) ||
          extraFooter?.(row),
      )
  );
}

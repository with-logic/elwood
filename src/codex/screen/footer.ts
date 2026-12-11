/**
 * Codex's native footer beneath the composer: the rule Codex 0.174 draws first, the status
 * footer (which Codex wraps onto continuation rows when it does not fit the terminal) and the
 * shortcuts hint, which says `esc to interrupt` while a 0.174 reply streams.
 * Implements PRD §5.3/§5.4, C-API-28/C-TRUST-01/C-CODEX-26/C-CODEX-28/C-CODEX-29.
 */

import { type CodexReasoningEffort, codexReasoningEfforts } from "../../core/reasoning-effort.ts";
import { normalizedScreenText } from "../../core/screen-text.ts";
import { codexServiceTierChoices } from "../../core/speed/types.ts";
import { nextWordExceedsWidth } from "./display-columns.ts";

/**
 * The effort labels of Codex's status footer. Codex shows `default` both when no effort is set
 * and when the effort is `none`, and for every effort before it applies the session's
 * configuration (C-API-28).
 */
const codexFooterEffortLabels = [...codexReasoningEfforts, "default"] as const;
export type CodexFooterEffortLabel = (typeof codexFooterEffortLabels)[number];

/**
 * Whether Codex labels `effort` on its footer once it applies the session's configuration.
 * Codex 0.172 labels every effort but `none`, including one the model does not list, which it
 * shows as the model's default effort (C-API-28).
 */
const codexFooterLabelsEffort = {
  none: false,
  minimal: true,
  low: true,
  medium: true,
  high: true,
  xhigh: true,
  max: true,
  ultra: true,
} as const satisfies Record<CodexReasoningEffort, boolean>;

/** Whether a session that requested `effort` shows a label other than `default` once configured. */
export function codexFooterShowsEffort(effort: CodexReasoningEffort | undefined): boolean {
  return effort !== undefined && codexFooterLabelsEffort[effort];
}

const tierBadges = codexServiceTierChoices.filter((tier) => tier !== "default").join("|");
/** The status footer's directory item: an absolute path after its ` · ` separator. */
const directoryItem = String.raw`· (?:~?\/|[A-Z]:[\\/])[^\n]*`;
const directory = ` ${directoryItem}`;
/** A row that starts with the directory item, which Codex 0.175.0 carries past a cut. */
const carriedDirectory = new RegExp(`^ {2}${directoryItem}$`);
/** A GPT model's name or display name, such as `gpt-6-luna` or `GPT-6.2-Sol`. */
const gptModel = String.raw`(?:gpt|GPT)-[\w.-]+(?: Terra)?`;
/** Any other model's name, as Codex shows it: a custom provider's `llama3.2` or `qwen2.5:7b`. */
const otherModel = String.raw`[A-Za-z0-9][\w.:/@+-]*`;
const planMode = String.raw`plan[ \t]+mode`;
const cycleHint = String.raw`[ \t]+\(⇧tab[ \t]+to[ \t]+cycle\)`;
// Fold the CLI's labels only. The model and the directory still match in their own columns.
const statusFooter = new RegExp(
  `^ {2}(?:(?<gptModel>${gptModel}) |${otherModel} )?` +
    `(?<effort>(?i:${codexFooterEffortLabels.join("|")}))(?: (?i:${tierBadges}))?` +
    `(?<directory>${directory})?(?: {2,}(?i:${planMode}${cycleHint}))?$`,
);

/**
 * The effort label of a status row, or undefined when `row` is not one. A GPT model's name
 * proves the row is Codex's status footer. Any other model's name, like a bare effort word,
 * needs its directory: on the row, or carried to the `next` row (C-CODEX-28), which counts
 * only as a continuation of a row the width cut. An indented row such as a composer's
 * `  priority high` proves nothing.
 */
function statusEffortLabel(
  row: string,
  next: string | undefined,
): CodexFooterEffortLabel | undefined {
  const groups = statusFooter.exec(row)?.groups;
  if (!groups) return undefined;
  const anchored =
    groups["gptModel"] !== undefined ||
    groups["directory"] !== undefined ||
    (next !== undefined && carriedDirectory.test(next));
  const effort = normalizedScreenText(groups["effort"]!);
  return anchored ? codexFooterEffortLabels.find((label) => label === effort) : undefined;
}

// While a reply streams, Codex 0.174 says `esc to interrupt` in its hint (C-CODEX-29). Where
// even `⚠ 3 · f2` leaves that longer hint no room, Codex 0.174 shortens the badge beside it to
// `⚠ 3`; no other row carries that bare form.
const streamingHint = String.raw`← for agents · esc to interrupt(?: ⚠ [1-9]\d*)?`;
// Beside a warnings badge that leaves no room, Codex drops `? for shortcuts` from the hint.
const hintFooter = new RegExp(
  `^(?:← for agents(?: · \\? for shortcuts)?|\\? for shortcuts|${streamingHint})$`,
);
const streamingHintRow = new RegExp(`^${streamingHint}$`);
// Native Codex right-aligns its warnings badge on any footer row, and shortens it to `⚠ 3 · f2`
// when it does not fit; a wrapped status row that ends full has one space before it. In Plan
// mode 0.172 draws `Plan mode (⇧tab to cycle)` in front of it, or `Plan mode` (at 60 columns
// and below, and at times when the long form fits).
const trailingBadges = new RegExp(
  String.raw` +(?:${planMode}(?:${cycleHint})?\s+·\s+)?` +
    String.raw`⚠\s+[1-9]\d*(?:\s+warnings?\s+·\s+f2\s+to\s+view|\s+·\s+f2)\s*$`,
  "i",
);
// The rest of a wrapped status footer: indented text that is not a caret, bullet or warning row.
const continuation = /^ {2}[^\s›»❯>•⚠]/;
// A badge of another shape or count is not the native one: it is not clearance.
const unknownBadge = /⚠\s+.*f2(?:\s+to\s+view)?\s*$/i;

/** A terminal of unknown width: no row can be proven cut, so no continuation is evidence. */
export const unknownCols = Number.POSITIVE_INFINITY;

/**
 * Whether `row` is the rule Codex 0.174 draws directly beneath its composer, where earlier
 * releases leave a blank row: `─` and nothing else, across exactly the terminal's width. A
 * row of dashes at any other width is transcript text, and with the terminal's width
 * unknown no row is the rule (C-CODEX-29).
 */
function isComposerRule(row: string, cols: number): boolean {
  // `─` takes one column, so the row's length is its width.
  return /^─+$/.test(row) && row.length === cols;
}

/**
 * Whether the terminal's width cut `row` before the first word of `next`. Codex moves a word
 * to the next row only when it does not fit, and it fills a row to the last column (0.170.0,
 * 30 to 160 columns). So `row` was cut only if that word, after one space, could not have
 * fitted beside it. Codex also breaks inside a word (after `/` or `-`), which leaves a
 * shorter piece; the whole word is the test that every real cut passes, whatever the rule.
 *
 * Codex 0.175.0 carries a ` · ` separator to the next row with the item after it, even when
 * ` ·` would fit, so when `next` starts with `· `, its first word is the separator and the
 * word after it, up to the next space (C-CODEX-26). At 40 columns, `  · /private/var/` under
 * a 38-column row measures `· /private/var/`: 38 + 1 + 15 > 40, a cut. The bare `·` would
 * measure 38 + 1 + 1 = 40, no cut. The `s` flag keeps a line separator from ending the match.
 */
function rowWasCut(row: string, next: string, cols: number): boolean {
  const firstWord = next.trim().replace(/^((?:· )?\S*).*$/s, "$1");
  return nextWordExceedsWidth(row, firstWord, cols);
}

/** Native footer rows beneath a composer, with the effort label of their status row if any. */
export type CodexFooter =
  | { readonly hasStatus: false }
  | { readonly hasStatus: true; readonly effortLabel: CodexFooterEffortLabel };

/** Only the hint's own words can vary. Codex draws it at column zero or two. */
function matchesHint(row: string, pattern: RegExp): boolean {
  return /^(?: {2})?[←?]/.test(row) && pattern.test(normalizedScreenText(row));
}

/** Codex 0.174's streaming hint row, beside no badge or the native one (C-CODEX-29). */
export function codexStreamingHintRow(row: string): boolean {
  return matchesHint(row.replace(trailingBadges, ""), streamingHintRow);
}

export function normalizeCodexFooterRow(row: string): string {
  return row.replace(trailingBadges, "").trimEnd();
}

/** Codex 0.175 exposes this queue shortcut only when there is staged input. */
export function codexDraftQueueShortcut(row: string): boolean {
  return /^ {2}tab to queue message(?: · esc to interrupt)?$/.test(row);
}

export function codexInputFooterHint(row: string, staged: boolean): boolean {
  return matchesHint(row, hintFooter) || (staged && codexDraftQueueShortcut(row));
}

/**
 * Classify the rows beneath a composer in a terminal `cols` columns wide: every row must
 * be native footer chrome. A continuation row is evidence only directly beneath a status
 * row (or another continuation) that the terminal's width cut, never alone. Codex 0.174's
 * rule counts only as the first row. Returns undefined when a row is not footer chrome.
 */
export function classifyCodexFooter(
  rowsBelow: readonly string[],
  cols: number,
): CodexFooter | undefined {
  const below = rowsBelow.map(normalizeCodexFooterRow);
  const footerRows = isComposerRule(below[0] ?? "", cols) ? below.slice(1) : below;
  let effortLabel: CodexFooterEffortLabel | undefined;
  // The status row, or continuation, that the current row would continue.
  let open: string | undefined;
  for (const [index, row] of footerRows.entries()) {
    const rowEffortLabel = statusEffortLabel(row, footerRows[index + 1]);
    const hasContinuationShape = continuation.test(row) && !unknownBadge.test(row);
    const continuesOpenRow =
      open !== undefined && hasContinuationShape && rowWasCut(open, row, cols);
    if (row === "") {
      // A blank row ends any wrapped footer: a continuation sits directly beneath its row.
      open = undefined;
    } else if (rowEffortLabel !== undefined) {
      effortLabel = rowEffortLabel;
      open = row;
    } else if (matchesHint(row, hintFooter)) {
      open = undefined;
    } else if (continuesOpenRow) {
      open = row;
    } else {
      return undefined;
    }
  }
  return effortLabel === undefined ? { hasStatus: false } : { hasStatus: true, effortLabel };
}

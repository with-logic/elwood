/** Read native option rows: fold wrapped descriptions into their options and parse the selection (PRD §4, §5.10). */
import { displayColumns } from "../screen/display-columns.ts";

// Codex draws an option row from column 2: a caret or two spaces, then the option's number.
// Groups: the caret or its blank, and the number.
const optionRow = /^ {2}(› | {2})(\d+)\. /;

function firstOptionRowIndex(rows: readonly string[], fromIndex: number): number {
  return rows.findIndex((row, index) => index >= fromIndex && optionRow.test(row));
}

export type QuestionBody = {
  readonly body: readonly string[];
  readonly titleStart: number;
  readonly choices:
    | {
        readonly firstOptionBodyRow: number;
        readonly title: readonly string[];
        readonly rows: readonly string[];
      }
    | undefined;
};

/** Find the title and numbered option block once per native panel. */
export function readQuestionBody(
  rawBody: readonly string[],
  kind: "queued" | "blocking",
  pageLabel?: string,
): QuestionBody {
  const body = rawBody.map((row) => row.trim());
  const first = body.findIndex(Boolean);
  const titleStart =
    pageLabel === undefined
      ? first
      : body[first] === pageLabel
        ? body.findIndex((row, index) => index > first && row !== "")
        : -1;
  if (titleStart < 0) return { body, titleStart, choices: undefined };
  const separator = kind === "queued" ? body.indexOf("", titleStart + 1) : -1;
  const afterSeparator =
    separator < 0 ? -1 : body.findIndex((row, index) => index > separator && row !== "");
  const start = afterSeparator < 0 ? firstOptionRowIndex(rawBody, titleStart + 1) : afterSeparator;
  if (start < 0 || !optionRow.test(rawBody[start]!))
    return { body, titleStart, choices: undefined };
  const blank = body.findIndex((row, index) => index > start && row === "");
  const title = body.slice(titleStart, start);
  while (title.at(-1) === "") title.pop();
  const rows = foldOptionRows(rawBody.slice(start, blank < 0 ? body.length : blank));
  return { body, titleStart, choices: { firstOptionBodyRow: start, title, rows } };
}

/** The columns where an option row's text resumes after each gap of two or more spaces. */
function gapEnds(row: string): readonly number[] {
  const optionPrefix = optionRow.exec(row)?.[0];
  if (optionPrefix === undefined) return [];
  return [...row.slice(optionPrefix.length).matchAll(/ {2,}(?=\S)/g)].map((gap) =>
    displayColumns(row.slice(0, optionPrefix.length + gap.index + gap[0].length)),
  );
}

/**
 * Drawn panel rows with each option's wrapped description joined to its option row by a newline.
 * Codex pads labels so every description starts in one column, the gap end all described options
 * share, and wraps a description too long for its row onto rows indented to that column.
 */
export function foldOptionRows(rows: readonly string[]): readonly string[] {
  const parsed = rows.map((row) => ({ row, ends: gapEnds(row) }));
  const described = parsed.filter(({ ends }) => ends.length > 0);
  const column = described[0]?.ends.find((end) =>
    described.every(({ ends }) => ends.includes(end)),
  );
  const folded: string[] = [];
  let describedAbove = false;
  for (const { row, ends } of parsed) {
    const text = row.trim();
    const last = folded.at(-1);
    const indent = row.length - row.trimStart().length;
    if (last !== undefined && describedAbove && text !== "" && indent === column) {
      folded[folded.length - 1] = `${last.trimEnd()}\n${text}`;
      continue;
    }
    folded.push(row);
    describedAbove = column !== undefined && ends.includes(column);
  }
  return folded;
}

/**
 * Whether wrapped terminal rows read as `text`. Each row break stood for the space the terminal
 * wrapped at or, inside a word too long for its row, for nothing.
 */
export function readsAsWrapped(shown: string | readonly string[], text: string): boolean {
  let rest = text;
  const rows = typeof shown === "string" ? shown.split("\n") : shown;
  for (const [index, row] of rows.entries()) {
    if (index > 0 && rest.startsWith(" ")) rest = rest.slice(1);
    if (!rest.startsWith(row)) return false;
    rest = rest.slice(row.length);
  }
  return rest === "";
}

/** The caret's index in the same consecutive option rows used for identity. */
export function nativeSelection(rows: readonly string[] | undefined): number | undefined {
  let count = 0;
  let selected: number | undefined;
  for (const line of rows ?? []) {
    const match = optionRow.exec(line);
    if (!match || Number(match[2]) !== count + 1) break;
    if (match[1] === "› ") selected = count;
    count += 1;
  }
  // Native queued choices include Other; modal choices include None of the above.
  return count > 1 ? selected : undefined;
}

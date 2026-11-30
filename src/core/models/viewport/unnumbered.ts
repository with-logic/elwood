/**
 * Reads model rows by their columns, so a row drawn without its number can be read by
 * position. Codex numbers only rows 1-9, the rows its digit keys select, and draws row 10
 * and later unnumbered in the same columns: the label where that row's two-digit number
 * would end, the description in the column of the row above (0.172.0). Such a row is one
 * past the row above it; with no numbered row above it in the window, nothing places it,
 * so it is not read as a row (PRD §5.7, C-API-23, C-API-24).
 */
import { type RowFields, rowPattern } from "../model-row.ts";

/** Where a row's number and description start, for placing the unnumbered rows below. */
export type RowColumns = { readonly number: number; readonly description: number };

export type ColumnRow = RowFields & { readonly cursor: boolean; readonly columns: RowColumns };

/** `rowPattern` without the number: cursor, label, two or more spaces, description. */
const unnumberedPattern = /^\s*(❯|›)?\s+(\S.*?)\s{2,}(\S.*?)\s*$/;
/** Where a line's first cell past the indent and cursor starts. */
const labelColumn = (line: string) => line.search(/[^\s❯›]/);
const stringLength = (text: string) => text.length;
/** Find the text offset first, then measure the columns occupied by the prefix. */
const descriptionColumn = (line: string, description: string, measure: (text: string) => number) =>
  measure(line.slice(0, line.trimEnd().length - description.length));

/** A numbered row and its columns. */
export function readNumberedRow(line: string, measure = stringLength): ColumnRow | undefined {
  const match = rowPattern.exec(line);
  if (match === null) return undefined;
  const description = match[4] as string;
  const columns = {
    number: line.search(/\d/),
    description: descriptionColumn(line, description, measure),
  };
  return {
    cursor: match[1] !== undefined,
    number: Number(match[2]),
    label: match[3] as string,
    description,
    columns,
  };
}

/**
 * The row after `above`, when the grammar allows positional inference and the label and
 * description align with the window's columns.
 */
export function readUnnumberedRow(
  line: string,
  above: ColumnRow | undefined,
  inferUnnumberedRowsAfter: number | undefined,
  measure = stringLength,
): ColumnRow | undefined {
  if (above === undefined || inferUnnumberedRowsAfter === undefined) return undefined;
  const number = above.number + 1;
  if (number <= inferUnnumberedRowsAfter) return undefined;
  const match = unnumberedPattern.exec(line);
  if (match === null) return undefined;
  const { columns } = above;
  const description = match[3] as string;
  // The label sits where this row's `N. ` would end; the description, in the column above.
  const labelPlaced = labelColumn(line) === columns.number + `${number}. `.length;
  const descriptionPlaced = descriptionColumn(line, description, measure) === columns.description;
  if (!(labelPlaced && descriptionPlaced)) return undefined;
  return {
    cursor: match[1] !== undefined,
    number,
    label: match[2] as string,
    description,
    columns,
  };
}

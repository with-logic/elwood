/** The contiguous selectable block inside a modern native picker (PRD §5.3, C-API-24). */
import { modelRowOf } from "../model-row.ts";
import type { PickerRow } from "../rows.ts";
import { blankOrRule, foreignViewportRow, viewportMarker } from "./syntax.ts";
import type { ViewportGrammar, ViewportItem } from "./types.ts";
import { type ColumnRow, readNumberedRow, readUnnumberedRow } from "./unnumbered.ts";

export class ViewportBlock {
  readonly items: ViewportItem[] = [];
  readonly rows: PickerRow[] = [];
  cursorOptionIndex = -1;
  readonly tail: string[] = [];
  offset = 0;
  above = false;
  below = false;
  remainingBelow: number | undefined = 0;
  cursorItemIndex = -1;
  partial = false;
  nativePartial = false;
  hasWrappedDescription = false;
  private ended = false;
  /** The last model row read, which places an unnumbered row below it. */
  private lastRow: ColumnRow | undefined;
  private readonly grammar: ViewportGrammar;
  private readonly prefix: boolean;

  constructor(grammar: ViewportGrammar, prefix: boolean) {
    this.grammar = grammar;
    this.prefix = prefix;
  }

  accept(line: string): boolean {
    if (blankOrRule.test(line)) {
      this.ended ||= this.items.length > 0;
      return true;
    }
    if (this.partial) return false;
    const marker = viewportMarker(line, this.grammar);
    if (marker !== undefined) return this.acceptMarker(marker);
    const { wrappedDescriptionColumns, inferUnnumberedRowsAfter } = this.grammar;
    const row =
      readNumberedRow(line, wrappedDescriptionColumns) ??
      readUnnumberedRow(line, this.lastRow, inferUnnumberedRowsAfter, wrappedDescriptionColumns);
    const disclosure = this.grammar.disclosure?.row.exec(line) ?? null;
    if (row !== undefined || disclosure !== null) return this.acceptItem(line, row, disclosure);
    if (this.acceptDescriptionContinuation(line)) return true;
    if (this.prefix && this.acceptPartial(line)) return true;
    if (this.items.length === 0) return !foreignViewportRow(line);
    this.ended = true;
    this.tail.push(line);
    return true;
  }

  /** The continuation repeats the description column's indent. */
  private acceptDescriptionContinuation(line: string): boolean {
    const fields = this.lastRow;
    if (this.grammar.wrappedDescriptionColumns === undefined || this.ended || fields === undefined)
      return false;
    const column = fields.columns.description;
    const fragment = line.slice(column).trimEnd();
    if (!(line.startsWith(" ".repeat(column)) && /^\S/u.test(fragment)) || foreignViewportRow(line))
      return false;

    const previous = this.rows.at(-1)!;
    const description = `${fields.description} ${fragment}`;
    const row = { ...previous, option: { ...previous.option, description } };
    this.rows[this.rows.length - 1] = row;
    this.items[this.items.length - 1] = { kind: "model", row };
    this.lastRow = { ...fields, description };
    this.hasWrappedDescription = true;
    return true;
  }

  private acceptPartial(line: string): boolean {
    if (this.ended) return false;
    if (/^\s*[❯›]\s*$/.test(line)) {
      this.partial = true;
      return true;
    }
    const model = /^\s*(?:❯|›)?\s*(\d+)(?:\.(?:\s.*)?)?$/.exec(line);
    const marker = this.grammar.partialMarker.exec(line);
    if (model !== null) {
      const number = Number(model[1]);
      if (!this.nextPartialModel(number)) return false;
    } else if (this.isDisclosurePrefix(line)) {
      this.nativePartial = true;
    } else if (marker !== null && this.grammar.markerSuffix.startsWith(marker[2] ?? "")) {
      if (marker[1] === "↑" ? this.items.length > 0 || this.above : this.items.length === 0)
        return false;
      this.nativePartial = true;
    } else return false;
    this.partial = true;
    return true;
  }

  private isDisclosurePrefix(line: string): boolean {
    const disclosure = this.grammar.disclosure;
    if (disclosure === undefined) return false;
    const match = disclosure.partial.exec(line);
    return match !== null && disclosure.label.startsWith((match[1] as string).trim());
  }

  private nextPartialModel(number: number): boolean {
    const previousNumber = this.lastRow?.number;
    return (
      Number.isSafeInteger(number) &&
      number > 0 &&
      (previousNumber === undefined ? this.above || number === 1 : number === previousNumber + 1)
    );
  }

  private acceptMarker(marker: {
    readonly direction: "↑" | "↓";
    readonly count: number | undefined;
  }): boolean {
    if (marker.direction === "↑") {
      if (this.items.length > 0 || this.above || this.ended) return false;
      this.above = true;
      this.offset = marker.count ?? 0;
    } else {
      if (this.items.length === 0 || this.below || this.ended) return false;
      this.below = true;
      this.remainingBelow = marker.count;
      this.ended = true;
    }
    return true;
  }

  private acceptItem(
    line: string,
    row: ColumnRow | undefined,
    disclosure: RegExpExecArray | null,
  ): boolean {
    if (this.ended) return false;
    const highlighted = row === undefined ? disclosure?.[1] : row.cursor;
    if (highlighted) {
      if (this.cursorItemIndex >= 0) return false;
      this.cursorItemIndex = this.items.length;
    }
    if (row !== undefined) return this.acceptModel(line, row);
    if (this.items.some((item) => item.kind === "disclosure")) return false;
    this.items.push({ kind: "disclosure", expanded: disclosure?.[2] === "▾" });
    return true;
  }

  private acceptModel(line: string, fields: ColumnRow): boolean {
    const { number } = fields;
    const previousNumber = this.lastRow?.number;
    if (
      !Number.isSafeInteger(number) ||
      number < 1 ||
      (previousNumber !== undefined && number !== previousNumber + 1)
    )
      return false;
    const row = modelRowOf(fields, line, this.grammar.agent, this.grammar.selector);
    if (fields.cursor) this.cursorOptionIndex = this.rows.length;
    this.rows.push(row);
    this.lastRow = fields;
    this.items.push({ kind: "model", row });
    return true;
  }
}

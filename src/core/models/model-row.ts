/** Constructs one native model row and its ordered projection (PRD §5.3, C-API-23/24). */
import type { ElwoodAgentKind } from "../activity/index.ts";
import type { AgentModelOption, PickerRow } from "./rows.ts";

/** Cursor, absolute model number, label, and description columns. */
export const rowPattern = /^\s*(❯|›)?\s*(\d+)\.\s+(.+?)\s{2,}(\S.*?)\s*$/;

/** A row's absolute model number and its label and description columns' text. */
export type RowFields = {
  readonly number: number;
  readonly label: string;
  readonly description: string;
};

export function modelRow(
  match: RegExpExecArray,
  line: string,
  agent: ElwoodAgentKind,
  selector: (label: string) => string | null = nativeModelSelector,
): PickerRow {
  const fields = {
    number: Number(match[2]),
    label: match[3] as string,
    description: match[4] as string,
  };
  return modelRowOf(fields, line, agent, selector);
}

/** A row from its fields, numbered on screen or read by its position (PRD §5.3, §5.7). */
export function modelRowOf(
  fields: RowFields,
  line: string,
  agent: ElwoodAgentKind,
  selector: (label: string) => string | null = nativeModelSelector,
): PickerRow {
  const labelText = fields.label;
  const claude = agent === "claude";
  const label = claude
    ? labelText
        .replace("✔", "")
        .replace(/\(recommended\)/i, "")
        .trim()
    : labelText.replace(/\((?:current|default)\)/gi, "").trim();
  return {
    absoluteRowNumber: fields.number,
    option: {
      label,
      id: selector(label),
      isCurrent: claude ? labelText.includes("✔") : /\(current\)/i.test(labelText),
      isDefault: (claude ? /\(recommended\)/i : /\(default\)/i).test(labelText),
      description: fields.description,
      raw: line.trim(),
    },
  };
}

export function inPickerOrder(seen: ReadonlyMap<number, PickerRow>): AgentModelOption[] {
  return [...seen.values()]
    .sort((left, right) => left.absoluteRowNumber - right.absoluteRowNumber)
    .map((row) => row.option);
}

export function nativeModelSelector(label: string): string {
  return label.toLowerCase().replace(/\s+/g, "-");
}

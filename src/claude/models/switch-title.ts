/** Locate Claude switch titles and retain ownership of hook-provided copy (PRD §5.3, C-ATTN-04). */
import { replyRow } from "../../core/models/dialog-region.ts";
import { normalizedScreenText } from "../../core/screen-text.ts";

export type ClaudeSwitchSubject = "model" | "effort level";

export function switchSubject(line: string): ClaudeSwitchSubject | undefined {
  switch (normalizedScreenText(line)) {
    case "switch model?":
      return "model";
    case "change effort level?":
      return "effort level";
    default:
      return undefined;
  }
}

/** An agent reply bullet; a title quoted directly beneath it is part of the reply. */
export function quotesTheTitle(lines: readonly string[], titleIndex: number): boolean {
  const above = lines[titleIndex - 1];
  return above !== undefined && replyRow.test(above);
}

/** A hook's reason can contain another title. Its native attribution is directly below its own title. */
export function switchHookInView(lines: readonly string[], titleIndex: number): boolean {
  if (lines[titleIndex] === undefined) return false;
  if (lines.slice(titleIndex + 1).some((line) => /\bpremodelswitch\b/i.test(line))) return true;
  let end = titleIndex;
  for (let i = titleIndex - 1; i >= 0; i--) {
    if (switchSubject(lines[i]!) === undefined) continue;
    const copy = normalizedScreenText(lines.slice(i + 1, end).join(" "));
    if (!quotesTheTitle(lines, i) && /^a premodelswitch hook\b/.test(copy)) return true;
    end = i;
  }
  return false;
}

/** Recreate the bracketed-paste mode changes recorded at startup, before the survey sends its
 * first prompt. These are CLI output (DECSET/DECRST 2004), distinct from the delimiters Elwood
 * writes when it sends a paste to a CLI (PRD §5.3, C-API-28). */
import { readFileSync } from "node:fs";
import { isRecord } from "../../src/core/predicates.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";

export function startupPasteModes(fixture: string): string {
  const url = new URL(`../fixtures/${fixture}.jsonl`, import.meta.url);
  const modes: string[] = [];
  for (const line of readFileSync(url, "utf8").trimEnd().split("\n")) {
    const entry: unknown = JSON.parse(line);
    if (!isSurveyEntry(entry)) throw new Error(`Invalid survey entry in ${fixture}`);
    if (entry.source === "step" && entry.name === "send prompt") break;
    if (entry.source !== "terminal" || entry.name !== "bracketed-paste") continue;
    if (!isRecord(entry.detail) || typeof entry.detail["on"] !== "boolean")
      throw new Error(`Invalid bracketed-paste mode in ${fixture}`);
    modes.push(entry.detail["on"] ? "\u001b[?2004h" : "\u001b[?2004l");
  }
  if (!modes.length) throw new Error(`No startup bracketed-paste signal in ${fixture}`);
  return modes.join("");
}

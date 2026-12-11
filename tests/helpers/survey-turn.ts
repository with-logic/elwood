/** Native hook and transcript rows for the public session replays (PRD §12, C-E2E-02/03/14/15). */
import { readFileSync } from "node:fs";
import { isRecord } from "../../src/core/predicates.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";

export function surveyTurn(fixture: string) {
  const entries = readFileSync(new URL(`../fixtures/${fixture}.jsonl`, import.meta.url), "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => {
      const row: unknown = JSON.parse(line);
      if (!isSurveyEntry(row)) throw new Error(`Invalid survey entry in ${fixture}`);
      return row;
    });
  return (source: "log" | "hook", name: string | readonly string[], index = 0) => {
    const names = typeof name === "string" ? [name] : name;
    const detail = entries
      .filter((row) => row.source === source && names.includes(row.name))
      .at(index)?.detail;
    if (!isRecord(detail))
      throw new Error(`Missing ${source}/${names.join("|")}[${index}] in ${fixture}`);
    return detail;
  };
}

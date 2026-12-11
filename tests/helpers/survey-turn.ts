/** Content-free native rows; replay callers restore only the prompt, reply, and local file names. */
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
  return (source: "log" | "hook", name: string, index = 0) => {
    const detail = entries
      .filter((row) => row.source === source && row.name === name)
      .at(index)?.detail;
    if (!isRecord(detail)) throw new Error(`Missing ${source}/${name}[${index}] in ${fixture}`);
    return detail;
  };
}

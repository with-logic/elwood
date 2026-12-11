/** Read the native hook or rollout record from a committed real-CLI signal survey. */
import { readFileSync } from "node:fs";
import { isRecord } from "../../src/core/predicates.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";

export function effortSignal(agent: "codex" | "claude", source: "hook" | "log", name: string) {
  const path =
    agent === "codex"
      ? "codex-0.175.0/signals/plain-turn"
      : "claude-2.1.341/signals/plain-turn.code-mode-off";
  const recording = readFileSync(new URL(`../fixtures/${path}.jsonl`, import.meta.url), "utf8");
  for (const line of recording.trimEnd().split("\n")) {
    const row: unknown = JSON.parse(line);
    if (isSurveyEntry(row) && row.source === source && row.name === name && isRecord(row.detail))
      return row.detail;
  }
  throw new Error(`Missing recorded ${agent} ${source} ${name}`);
}

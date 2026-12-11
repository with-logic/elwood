/** Native settings records before and after the Codex 0.175.0 model-and-effort switch (C-API-24). */
import { readFileSync } from "node:fs";
import { isRecord } from "../../src/core/predicates.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";

const survey = new URL("../fixtures/codex-0.175.0/signals/model-and-effort.jsonl", import.meta.url);
const [original, applied] = readFileSync(survey, "utf8")
  .trim()
  .split("\n")
  .flatMap((line) => {
    const entry: unknown = JSON.parse(line);
    if (
      !isSurveyEntry(entry) ||
      entry.source !== "log" ||
      entry.name !== "event_msg/thread_settings_applied"
    )
      return [];
    if (!isRecord(entry.detail)) throw new Error("Missing recorded settings");
    const { timestamp, type, payload } = entry.detail;
    if (!isRecord(payload) || typeof payload["thread_id"] !== "string")
      throw new Error("Missing recorded thread");
    return [
      { row: JSON.stringify({ timestamp, type, payload }), nativeSessionId: payload["thread_id"] },
    ];
  });
if (!(original && applied) || original.nativeSessionId !== applied.nativeSessionId)
  throw new Error(
    "The model-and-effort survey needs settings before and after one thread's selection",
  );
export const codexSettingsFixture = {
  original: original.row,
  applied: applied.row,
  nativeSessionId: applied.nativeSessionId,
};

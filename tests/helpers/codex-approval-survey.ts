/** Validated hook and rollout evidence from the Codex 0.175.0 approval survey (C-ATTN-01/02). */
import { readFileSync } from "node:fs";
import { isRecord } from "../../src/core/predicates.ts";
import { isSurveyEntry, type SurveyEntry } from "../e2e/survey/entry.ts";

const entries = readFileSync(
  new URL("../fixtures/codex-0.175.0/signals/approval.jsonl", import.meta.url),
  "utf8",
)
  .trimEnd()
  .split("\n")
  .map((line): SurveyEntry => {
    const parsed: unknown = JSON.parse(line);
    if (!isSurveyEntry(parsed)) throw new Error("Invalid approval survey entry");
    return parsed;
  });
function detail(entry: SurveyEntry | undefined) {
  if (!isRecord(entry?.detail)) throw new Error("Missing approval survey detail");
  return entry.detail;
}
function payload(row: Record<string, unknown>) {
  if (!isRecord(row["payload"])) throw new Error("Missing approval rollout payload");
  return row["payload"];
}
const requestAt = entries.findIndex(
  (row) => row.source === "hook" && row.name === "PermissionRequest",
);
export const approvalRequest = detail(entries[requestAt]);
export const beforeApproval = entries
  .slice(0, requestAt)
  .filter((row) => row.source === "hook")
  .map((row) => ({ name: row.name, detail: detail(row) }));
const subsequent = entries.slice(requestAt + 1).filter((row) => row.source === "log");
export const completion = detail(subsequent.find((row) => row.name === "event_msg/item_completed"));
export const approvalCompletion = payload(completion);
export const abortedPayload = payload(
  detail(subsequent.find((row) => row.name === "event_msg/turn_aborted")),
);

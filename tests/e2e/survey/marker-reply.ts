/** Live-only checks on raw Stop hooks. The survey scrubber removes these synthetic markers. */
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CanaryCheckFailure } from "../../../scripts/canary/stages.ts";
import { toolOutputText } from "../../../src/codex/transcript/summary.ts";
import { isRecord } from "../../../src/core/predicates.ts";
import type { CodexScenarioContext } from "./codex-survey.ts";
import type { SurveyEntry } from "./entry.ts";
import { type TurnEnd, turn } from "./steps.ts";

export function rememberMarker() {
  const marker = randomUUID();
  return { marker, prompt: `Remember this code for later: ${marker}. Reply only OK.` };
}

export const recallPrompt = "Which code did I ask you to remember? Reply with just the code.";

export function requireMarkerReply(entries: readonly SurveyEntry[], marker: string) {
  const stop = entries.findLast((entry) => entry.source === "hook" && entry.name === "Stop");
  const reply = isRecord(stop?.detail) ? stop.detail["last_assistant_message"] : undefined;
  if (typeof reply !== "string" || !reply.includes(marker))
    throw new CanaryCheckFailure("decision smoke: assistant reply missing expected value");
}

/** Keep the original five-second tool in flight and require an answer only its file read reveals. */
export async function readToolMarker(context: CodexScenarioContext, end: TurnEnd) {
  const marker = randomUUID();
  writeFileSync(join(context.project.cwd, "MARKER.txt"), marker);
  await turn(
    context,
    end,
    "Run the shell command `sleep 5 && cat MARKER.txt`, then reply with the file contents.",
    120_000,
  );
  if (context.canary) verifyToolMarker(context.recording.raw(), marker);
}

export function verifyToolMarker(entries: readonly SurveyEntry[], marker: string) {
  const calls = new Set<string>();
  for (const row of entries) {
    if (row.source !== "log" || !isRecord(row.detail)) continue;
    const payload = row.detail["payload"];
    if (!isRecord(payload) || typeof payload["call_id"] !== "string") continue;
    if (
      row.name === "response_item/custom_tool_call" ||
      row.name === "response_item/function_call"
    ) {
      calls.add(payload["call_id"]);
    } else if (
      (row.name === "response_item/custom_tool_call_output" ||
        row.name === "response_item/function_call_output") &&
      calls.has(payload["call_id"]) &&
      toolOutputText(payload["output"])?.includes(marker)
    ) {
      requireMarkerReply(entries, marker);
      return;
    }
  }
  throw new CanaryCheckFailure("decision smoke: workspace file read unconfirmed");
}

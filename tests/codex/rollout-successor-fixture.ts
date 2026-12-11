/** Recorded Codex root boundaries and their re-keyed successor fixtures (C-CODEX-31). */
import assert from "node:assert/strict";
import { isRecord } from "../../src/core/predicates.ts";
import { surveyTurn } from "../helpers/survey-turn.ts";

export function boundaries(scenario: "plain-turn" | "esc-interrupt") {
  const row = surveyTurn(`codex-0.175.0/signals/${scenario}`);
  const boundary = (kind: string) => {
    const detail = row("log", `event_msg/${kind}`);
    const { type, timestamp, payload } = detail;
    assert(type === "event_msg" && typeof timestamp === "string", `Invalid signal in ${scenario}`);
    assert(
      isRecord(payload) && payload["type"] === kind && typeof payload["turn_id"] === "string",
      `Invalid turn boundary in ${scenario}`,
    );
    return {
      type,
      timestamp,
      payload: { ...payload, type: payload["type"], turn_id: payload["turn_id"] },
    };
  };
  const end = scenario === "esc-interrupt" ? "turn_aborted" : "task_complete";
  return {
    start: boundary("task_started"),
    end: boundary(end),
  };
}

export function recordedSuccessor(id = "second-root") {
  const { start, end } = boundaries("esc-interrupt");
  const rekey = (record: typeof start) => {
    const payload: Readonly<Record<string, unknown>> = record.payload;
    const attribution = payload["turn_attribution"];
    return {
      ...record,
      payload: {
        ...payload,
        root_turn_id: id,
        turn_id: id,
        ...(isRecord(attribution) && {
          turn_attribution: { ...attribution, root_turn_id: id, turn_id: id },
        }),
      },
    };
  };
  return { start: rekey(start), end: rekey(end) };
}

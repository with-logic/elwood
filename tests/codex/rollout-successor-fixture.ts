/** Recorded Codex root boundaries and their re-keyed successor fixtures (C-CODEX-30). */
import assert from "node:assert/strict";
import { isRecord } from "../../src/core/predicates.ts";
import { surveyTurn } from "../helpers/survey-turn.ts";

export function boundaries(scenario: string) {
  const row = surveyTurn(`codex-0.175.0/signals/${scenario}`);
  const boundary = (names: readonly string[]) => {
    const detail = row("log", names);
    const { type, timestamp, payload } = detail;
    assert(type === "event_msg" && typeof timestamp === "string", `Invalid signal in ${scenario}`);
    assert(
      isRecord(payload) &&
        typeof payload["type"] === "string" &&
        typeof payload["turn_id"] === "string" &&
        names.includes(`event_msg/${payload["type"]}`),
      `Invalid turn boundary in ${scenario}`,
    );
    return {
      type,
      timestamp,
      payload: { ...payload, type: payload["type"], turn_id: payload["turn_id"] },
    };
  };
  return {
    start: boundary(["event_msg/task_started"]),
    end: boundary(["event_msg/task_complete", "event_msg/turn_aborted"]),
  };
}

export function recordedSuccessor(successorTurnId = "second-root") {
  const { start, end } = boundaries("esc-interrupt");
  const rekey = (record: typeof start) => {
    const payload: Readonly<Record<string, unknown>> = record.payload;
    const attribution = payload["turn_attribution"];
    return {
      ...record,
      payload: {
        ...payload,
        root_turn_id: successorTurnId,
        turn_id: successorTurnId,
        ...(isRecord(attribution) && {
          turn_attribution: {
            ...attribution,
            root_turn_id: successorTurnId,
            turn_id: successorTurnId,
          },
        }),
      },
    };
  };
  return { start: rekey(start), end: rekey(end) };
}

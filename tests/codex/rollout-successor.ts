/** Re-key a recorded root turn consistently across Codex's redundant attribution fields. */
import { isRecord } from "../../src/core/predicates.ts";
import { boundaries } from "./rollout-turns-harness.ts";

export function recordedSuccessor() {
  const { start, end } = boundaries("esc-interrupt");
  const rekey = (record: typeof start) => {
    const payload: Readonly<Record<string, unknown>> = record.payload;
    const attribution = payload["turn_attribution"];
    const id = "second-root";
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

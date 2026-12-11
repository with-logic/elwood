/** Re-key a recorded root turn consistently across Codex's attribution fields (§7A.3, C-CODEX-30). */
import { isRecord } from "../../src/core/predicates.ts";
import { boundaries } from "./rollout-turns-harness.ts";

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

/** Root start records can confirm a physical Enter. Child and malformed records cannot (§5.7). */
import { expect, test } from "vitest";
import { rootTurnStartId } from "../../src/codex/transcript/root-turn-start.ts";

const payload = { type: "task_started", turn_id: "root" };
const event = (fields: object) => ({
  type: "event_msg",
  payload: { ...payload, ...fields },
});

test("recognizes an explicit task start with a usable turn ID and compatible root attribution", () => {
  for (const item of [
    event({}),
    event({ root_turn_id: "root", turn_attribution: {} }),
    event({
      turn_attribution: {
        root_turn_id: "root",
        turn_id: "root",
        parent_turn_id: null,
      },
    }),
  ])
    expect(rootTurnStartId(item)).toBe("root");
});

test("ignores other records, malformed starts, and starts attributed to a child", () => {
  for (const item of [
    null,
    { type: "other", payload },
    { type: "event_msg" },
    event({ type: "task_complete" }),
    event({ turn_id: 42 }),
    event({ turn_id: "  " }),
    event({ root_turn_id: "another" }),
    event({ turn_attribution: null }),
    event({ turn_attribution: { parent_turn_id: "parent" } }),
    event({ turn_attribution: { root_turn_id: "another" } }),
    event({ turn_attribution: { turn_id: "another" } }),
  ])
    expect(rootTurnStartId(item)).toBeUndefined();
});

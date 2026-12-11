/** Root start records can confirm a physical Enter. Child and malformed records cannot (§5.7). */
import { expect, test } from "vitest";
import { codexRolloutBoundary } from "../../src/codex/transcript/rollout-boundary.ts";

const payload = { type: "task_started", turn_id: "root" };
const event = (fields: object) => ({
  type: "event_msg",
  payload: { ...payload, ...fields },
});

test.each([
  { name: "implicit root", item: event({}), expected: "root" },
  {
    name: "matching root ID",
    item: event({ root_turn_id: "root", turn_attribution: {} }),
    expected: "root",
  },
  {
    name: "explicit root attribution",
    item: event({
      turn_attribution: { root_turn_id: "root", turn_id: "root", parent_turn_id: null },
    }),
    expected: "root",
  },
  { name: "null record", item: null, expected: undefined },
  { name: "other envelope", item: { type: "other", payload }, expected: undefined },
  { name: "missing payload", item: { type: "event_msg" }, expected: undefined },
  { name: "completed task", item: event({ type: "task_complete" }), expected: undefined },
  { name: "numeric turn ID", item: event({ turn_id: 42 }), expected: undefined },
  { name: "blank turn ID", item: event({ turn_id: "  " }), expected: undefined },
  { name: "different root ID", item: event({ root_turn_id: "another" }), expected: undefined },
  { name: "null attribution", item: event({ turn_attribution: null }), expected: undefined },
  {
    name: "child turn",
    item: event({ turn_attribution: { parent_turn_id: "parent" } }),
    expected: undefined,
  },
  {
    name: "different attributed root",
    item: event({ turn_attribution: { root_turn_id: "another" } }),
    expected: undefined,
  },
  {
    name: "different attributed turn",
    item: event({ turn_attribution: { turn_id: "another" } }),
    expected: undefined,
  },
])("$name yields $expected", ({ item, expected }) => {
  const boundary = codexRolloutBoundary(item);
  expect(boundary?.phase === "start" ? boundary.turnId : undefined).toBe(expected);
});

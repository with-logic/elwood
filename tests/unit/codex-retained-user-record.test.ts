/** Only live, attributed native user records can settle a managed send (C-API-81). */
import { expect, test, vi } from "vitest";
import { CodexQueuedPrompts } from "../../src/codex/session/queued-prompts.ts";
import { watchRetainedRollout } from "../../src/codex/session/retained-rollout.ts";
import { watchRetainedUserRecords } from "../../src/codex/transcript/retained-user-record.ts";

const path = "/fixture/rollout";
const start = { phase: "start", type: "task_started", turnId: "root" } as const;
const end = { phase: "end", type: "task_complete", turnId: "root" } as const;
const timestamp = "2026-12-22T00:00:00.000Z";
const user = {
  type: "event_msg",
  timestamp,
  payload: { type: "user_message", message: "Retained prompt" },
};

test("C-API-81 a verified user record does not infer retained delivery without a retained send", () => {
  const accept = vi.fn();
  const observe = watchRetainedRollout(
    {},
    new Set(),
    new CodexQueuedPrompts(),
    accept,
    () => "root",
  );
  expect(observe("root", "Earlier handoff", Date.parse(timestamp))).toBeUndefined();
  expect(accept).not.toHaveBeenCalled();
});

test("C-API-81 a legacy user event inherits only a current root in the same file", () => {
  const read = watchRetainedUserRecords();
  const accept = vi.fn();
  read(path, user, undefined, accept);
  read(path, null, start, accept);
  read("/fixture/different-rollout", user, undefined, accept);
  read(path, { ...user, type: "response_item" }, undefined, accept);
  read(path, { ...user, payload: { type: "user_message", message: 17 } }, undefined, accept);
  read(path, { ...user, timestamp: undefined }, undefined, accept);
  read(path, { ...user, timestamp: "unknown" }, undefined, accept);
  read(path, { ...user, payload: { ...user.payload, root_turn_id: "child" } }, undefined, accept);
  read(path, { ...user, payload: { ...user.payload, parent_turn_id: "root" } }, undefined, accept);
  read(path, { ...user, payload: { ...user.payload, turn_id: "child" } }, undefined, accept);
  read(
    path,
    { ...user, payload: { ...user.payload, turn_attribution: { parent_turn_id: "root" } } },
    undefined,
    accept,
  );
  expect(accept).not.toHaveBeenCalled();
  read(path, user, undefined);
  read(path, user, undefined, accept);
  read(path, { ...user, payload: { ...user.payload, turn_id: "root" } }, undefined, accept);
  expect(accept.mock.calls).toEqual(
    Array.from({ length: 2 }, () => ["root", "Retained prompt", Date.parse(timestamp)]),
  );
  read(path, null, { ...end, turnId: "different" }, accept);
  read("/fixture/different-rollout", null, end, accept);
  read(path, null, end, accept);
  read(path, user, undefined, accept);
  expect(accept).toHaveBeenCalledTimes(2);
});

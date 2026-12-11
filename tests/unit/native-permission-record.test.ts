/** Negative controls for each native permission receipt (C-ATTN-01). */
import { expect, test } from "vitest";
import type { ElwoodActivityEvent } from "../../src/core/activity/index.ts";
import { permissionResultRecord } from "../../src/core/permission-record.ts";

const turn = { nativeSessionId: "session", id: "turn" };
const event = {
  agent: "claude",
  elwoodSessionId: "elwood",
  source: "transcript",
  kind: "tool_result",
  label: "tool",
  toolUseId: "tool",
} as const;
const row = {
  type: "user",
  isSidechain: false,
  sessionId: "session",
  promptId: "turn",
  timestamp: "2026-12-11T12:00:00Z",
};
test.each([
  ["missing timestamp", { timestamp: undefined }, {}],
  ["foreign activity", {}, { kind: "other" }],
  ["missing tool", {}, { toolUseId: "" }],
  ["assistant", { type: "assistant" }, {}],
  ["child", { isSidechain: true }, {}],
  ["foreign session", { sessionId: "other" }, {}],
  ["foreign prompt", { promptId: "other" }, {}],
] as const)("C-ATTN-01 ignores Claude %s", (_name, fields, activity) => {
  expect(
    permissionResultRecord(
      { ...event, ...activity } as ElwoodActivityEvent,
      { ...row, ...fields },
      turn,
    ),
  ).toBeUndefined();
});
const codex = { ...event, agent: "codex" } as const;
const payload = {
  type: "item_completed",
  thread_id: "session",
  turn_id: "turn",
  item: { type: "CommandExecution", id: "tool" },
};
test.each([
  ["foreign row", "response_item", payload],
  ["malformed", "event_msg", null],
  ["other turn", "event_msg", { ...payload, turn_id: "other" }],
  ["other thread", "event_msg", { ...payload, thread_id: "other" }],
  ["unrelated event", "event_msg", { ...payload, type: "other" }],
  ["unbound item", "event_msg", { ...payload, thread_id: undefined }],
  ["missing item", "event_msg", { ...payload, item: null }],
  ["non-command", "event_msg", { ...payload, item: { type: "UserMessage", id: "tool" } }],
  ["missing id", "event_msg", { ...payload, item: { type: "CommandExecution" } }],
])("C-ATTN-01 ignores Codex %s", (_name, type, record) => {
  expect(
    permissionResultRecord(codex, { type, payload: record, timestamp: row.timestamp }, turn),
  ).toBeUndefined();
});

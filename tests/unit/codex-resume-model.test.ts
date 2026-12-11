/** Model evidence in the verified Codex resume rollout (PRD §5.6, C-CODEX-21). */
import { closeSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { seedCodexResumeCursor } from "../../src/codex/transcript/resume-cursor.ts";
import { readCodexResumeModel } from "../../src/codex/transcript/resume-model.ts";
import { tempDirForUnit } from "./helpers.ts";

const id = "native-session";
const header = JSON.stringify({ type: "session_meta", payload: { id } });
const context = (model: unknown) => JSON.stringify({ type: "turn_context", payload: { model } });

function rollout(body: string): string {
  const path = join(tempDirForUnit(), "rollout.jsonl");
  writeFileSync(path, `${header}\n${body}`);
  return path;
}

test("C-CODEX-21 matches the native thread ID before reading the latest complete model", () => {
  const path = rollout(
    `${context("old")}\n${context("provider/β-model:latest")}\n${context("unfinished")}`,
  );
  expect(seedCodexResumeCursor(path, id, true)?.model).toBe("provider/β-model:latest");
  expect(seedCodexResumeCursor(path, id)?.model).toBeUndefined();
  expect(seedCodexResumeCursor(path, "different", true)).toBeUndefined();
});

test("C-CODEX-21 reads a bounded tail and skips a row cut at the read boundary", () => {
  const long = JSON.stringify({ type: "response_item", payload: "X".repeat(1024 * 1024) });
  const path = rollout(`${context("old")}\n${long}\n${context("new")}\n`);
  const oldOnly = rollout(`${context("old")}\n${long}\n`);
  expect(seedCodexResumeCursor(path, id, true)?.model).toBe("new");
  expect(seedCodexResumeCursor(oldOnly, id, true)?.model).toBeUndefined();
});

test("C-CODEX-21 accepts a complete context that starts exactly at the tail boundary", () => {
  const model = `${context("at-boundary")}\n`;
  const body = (padding: string) =>
    `${JSON.stringify({ type: "response_item", payload: padding })}\n`;
  const paddingBytes = 1024 * 1024 - Buffer.byteLength(model) - Buffer.byteLength(body(""));
  const path = rollout(model + body("X".repeat(paddingBytes)));
  expect(seedCodexResumeCursor(path, id, true)).toMatchObject({ model: "at-boundary" });
});

test.each([
  ["another non-context record", '{"type":"event_msg","payload":{"type":"task_complete"}}'],
  ["no payload", '{"type":"turn_context"}'],
  ["empty model", context(" ")],
  ["malformed Unicode", context("\ud800")],
  ["NUL in model", context("bad\0model")],
  ["oversize model", context("é".repeat(513))],
  ["a malformed row", "{broken"],
  ["a non-record row", "null"],
  ["a record without its native type", "{}"],
  ["a newline-only row", ""],
])("C-CODEX-21 does not guess a model with %s", (_case, row) => {
  expect(seedCodexResumeCursor(rollout(`${row}\n`), id, true)).toMatchObject({ model: undefined });
});

test.each([
  '{"type":"compacted","payload":{}}',
  '{"type":"event_msg","payload":{"type":"thread_rolled_back","num_turns":1}}',
  '{"type":"turn_context","payload":{}}',
])("C-CODEX-21 a later %s prevents using older model evidence", (barrier) => {
  expect(seedCodexResumeCursor(rollout(`${context("old")}\n${barrier}\n`), id, true)).toMatchObject(
    {
      model: undefined,
    },
  );
});

test.each([
  null,
  {},
  { model: " " },
])("C-CODEX-21 incomplete own settings prevent replaying stale model evidence", (settings) => {
  const applied = JSON.stringify({
    type: "event_msg",
    payload: { type: "thread_settings_applied", thread_id: id, thread_settings: settings },
  });
  const path = rollout(`${context("old")}\n${applied}\n`);
  expect(seedCodexResumeCursor(path, id, true)).toMatchObject({
    model: undefined,
    modelReadFailed: false,
  });
});

test("C-CODEX-21 an incomplete or failed read gives no model", () => {
  const fd = openSync(rollout(""), "r");
  try {
    expect(readCodexResumeModel(fd, 1024, id)).toEqual({ model: undefined, failed: true });
  } finally {
    closeSync(fd);
  }
  expect(readCodexResumeModel(-1, 1024, id)).toEqual({ model: undefined, failed: true });
});

test("C-CODEX-21 accepts a model exactly one KiB in UTF-8", () => {
  const model = "é".repeat(512);
  const path = rollout(`${context(model)}\n`);
  expect(seedCodexResumeCursor(path, id, true)).toMatchObject({ model });
});

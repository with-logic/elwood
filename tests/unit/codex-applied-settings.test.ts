/** Post-selection Codex settings from the verified thread rollout (PRD §5.3, C-API-24). */
import { appendFileSync, renameSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { observeCodexAppliedSettings } from "../../src/codex/transcript/applied-settings.ts";
import { codexSettingsFixture } from "../helpers/codex-applied-settings-fixture.ts";
import { tempDirForUnit } from "./helpers.ts";

const timestamp = "2026-12-10T12:00:00.000Z";
const { nativeSessionId: id } = codexSettingsFixture;
const original = codexSettingsFixture.original.replace("<text:24>", timestamp);
const applied = codexSettingsFixture.applied.replace("<text:24>", timestamp);
beforeEach(() => vi.spyOn(Date, "now").mockReturnValue(Date.parse(timestamp)));
afterEach(() => vi.restoreAllMocks());

function fixture(body = "") {
  const dir = tempDirForUnit();
  const path = join(dir, "rollout.jsonl");
  const header = JSON.stringify({ type: "session_meta", payload: { id } });
  writeFileSync(path, `${header}\n${body}`, { mode: 0o600 });
  const locator = () => JSON.stringify({ nativeSessionId: id, path });
  const begin = () => observeCodexAppliedSettings(dir, id, locator);
  return { dir, path, begin };
}

test("C-API-24 reads the surveyed model and effort only after the selection baseline", () => {
  const { path, begin } = fixture(`${applied}\n`);
  const poll = begin();
  expect(poll?.()).toBeUndefined();
  appendFileSync(path, `${applied.replace(timestamp, "2025-01-01T00:00:00.000Z")}\n`);
  expect(poll?.()).toBeUndefined();
  appendFileSync(path, applied.slice(0, 60));
  expect(poll?.()).toBe("pending");
  appendFileSync(path, applied.slice(60));
  expect(poll?.()).toBe("pending");
  appendFileSync(path, "\n");
  expect(poll?.()).toEqual({ model: "gpt-6-astra", effort: "low" });
  appendFileSync(path, `${applied}\n${original}\n`);
  expect(poll?.()).toEqual({ model: "gpt-6-luna", effort: "medium" });
  expect(poll?.()).toEqual({ model: "gpt-6-luna", effort: "medium" });
});

test("C-API-24 ignores a record started before selection, foreign threads and unrelated rows", () => {
  const { path, begin } = fixture(" ");
  const poll = begin();
  appendFileSync(path, applied);
  expect(poll?.()).toBeUndefined();
  appendFileSync(path, "\n");
  appendFileSync(path, `${applied.replaceAll(id, "other")}\n`);
  const unrelated = [
    null,
    { type: "turn_context", payload: { model: "gpt-6-astra" } },
    { type: "event_msg", payload: null },
    { type: "event_msg", payload: { type: "other" } },
  ];
  appendFileSync(path, `{malformed}\n${unrelated.map((row) => JSON.stringify(row)).join("\n")}\n`);
  expect(poll?.()).toBeUndefined();
  appendFileSync(path, `${applied}\n`);
  expect(poll?.()).toEqual({ model: "gpt-6-astra", effort: "low" });
});

test("C-API-24 a missing, unreadable or mismatched rollout leaves screen confirmation available", () => {
  const { dir, path } = fixture();
  expect(observeCodexAppliedSettings(dir, undefined, () => "unused")).toBeUndefined();
  expect(observeCodexAppliedSettings(dir, id, () => undefined)).toBeUndefined();
  expect(observeCodexAppliedSettings(dir, id, () => "{}")).toBeUndefined();
  const other = "different";
  expect(
    observeCodexAppliedSettings(dir, other, () => JSON.stringify({ nativeSessionId: other, path })),
  ).toBeUndefined();
});

test("C-API-24 consumes large deltas in bounded polls before reporting the latest selection", () => {
  const { path, begin } = fixture();
  const poll = begin();
  appendFileSync(path, `${applied}\n${" ".repeat(300_000)}\n${original}\n`);
  expect(poll?.()).toBe("pending");
  expect(poll?.()).toEqual({ model: "gpt-6-luna", effort: "medium" });
});

test("C-API-24 withholds an earlier match through an unfinished row and split UTF-8 character", () => {
  const { path, begin } = fixture();
  const poll = begin();
  appendFileSync(path, `${applied}\n`);
  expect(poll?.()).toEqual({ model: "gpt-6-astra", effort: "low" });
  appendFileSync(path, original);
  expect(poll?.()).toBe("pending");
  expect(poll?.()).toBe("pending");
  appendFileSync(path, "\n");
  appendFileSync(path, Buffer.from([0xc2]));
  expect(poll?.()).toBe("pending");
  expect(poll?.()).toBe("pending");
  appendFileSync(path, Buffer.from([0xa2, 0x0a]));
  expect(poll?.()).toEqual({ model: "gpt-6-luna", effort: "medium" });
});

test("C-API-24 drains a pre-selection partial before exposing evidence behind its large suffix", () => {
  const { path, begin } = fixture("{");
  const poll = begin();
  expect(poll?.()).toBeUndefined();
  appendFileSync(path, `${" ".repeat(300_000)}}\n${original}\n`);
  expect(poll?.()).toBe("pending");
  expect(poll?.()).toEqual({ model: "gpt-6-luna", effort: "medium" });
});

test.each([
  "replace",
  "truncate",
])("C-API-24 a %s invalidates even cached settings", (operation) => {
  const { path, begin } = fixture();
  const poll = begin();
  appendFileSync(path, `${applied}\n`);
  expect(poll?.()).toEqual({ model: "gpt-6-astra", effort: "low" });
  if (operation === "replace") {
    renameSync(path, `${path}.old`);
    writeFileSync(path, `${original}\n`);
  } else {
    truncateSync(path);
  }
  expect(poll?.()).toBeUndefined();
  appendFileSync(path, `${original}\n${applied}\n`);
  expect(poll?.()).toBeUndefined();
});

test.each([
  ["missing settings", null],
  ["non-string model", { model: 5 }],
  ["empty model", { model: "" }],
] as const)("C-API-24 reads a model without an effort, then clears it on %s", (_variant, invalid) => {
  const { path, begin } = fixture();
  const poll = begin();
  const appendSettings = (value: unknown) =>
    appendFileSync(
      path,
      `${JSON.stringify({
        type: "event_msg",
        timestamp,
        payload: { type: "thread_settings_applied", thread_id: id, thread_settings: value },
      })}\n`,
    );
  appendSettings({ model: "provider/custom:1", reasoning_effort: null });
  expect(poll?.()).toEqual({ model: "provider/custom:1" });
  appendSettings(invalid);
  expect(poll?.()).toBeUndefined();
});

test("C-API-24 a rewritten native session header invalidates cached picker settings", () => {
  const { path, begin } = fixture();
  const poll = begin();
  appendFileSync(path, `${applied}\n`);
  expect(poll?.()).toEqual({ model: "gpt-6-astra", effort: "low" });
  const other = "x".repeat(id.length);
  const foreignHeader = JSON.stringify({ type: "session_meta", payload: { id: other } });
  // The same inode, file size and previously matching row remain visible to the picker.
  writeFileSync(path, `${foreignHeader}\n${applied}\n`);
  expect(poll?.()).toBeUndefined();
  appendFileSync(path, `${original}\n`);
  expect(poll?.()).toBeUndefined();
});

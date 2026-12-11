/** Regression checks on Codex startup and resume canary recordings (C-E2E-34, C-TURN-03). */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { verifyDecisions, verifyDefaultTurn } from "../../../e2e/canary/smoke.ts";
import { isSurveyEntry } from "../../../e2e/survey/entry.ts";

function recording(name: "plain-turn" | "resume") {
  const fixture = new URL(`../../../fixtures/codex-0.175.0/signals/${name}.jsonl`, import.meta.url);
  return readFileSync(fixture, "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const entry: unknown = JSON.parse(line);
      if (!isSurveyEntry(entry)) throw new Error(`Invalid ${name} recording`);
      return entry;
    });
}

test("C-E2E-34 requires a default footer before Codex applies its configuration", () => {
  const entries = recording("plain-turn");
  const prompt = entries.findIndex(
    (entry) => entry.source === "step" && entry.name === "send prompt",
  );
  const atMs = entries[prompt]!.atMs;
  const observed = { source: "step", name: "configured Codex startup", atMs } as const;
  entries.splice(prompt, 0, { ...observed, detail: { sawDefault: true } });
  expect(() => verifyDefaultTurn(entries)).not.toThrow();
  const planTurn = entries.map((entry) =>
    entry.source === "log" && entry.name === "event_msg/task_started"
      ? { ...entry, detail: { payload: { collaboration_mode_kind: "plan" } } }
      : entry,
  );
  expect(() => verifyDefaultTurn(planTurn)).toThrow("Codex turn did not start in Default mode");
  entries.splice(prompt, 1, { ...observed, detail: { sawDefault: false } });
  expect(() => verifyDefaultTurn(entries)).toThrow("configured Codex startup");
});

test("C-TURN-03 rejects Codex resume edges before the next submit", () => {
  const item = { id: "codex/resume", scenario: "resume", agent: "codex" } as const;
  const entries = recording("resume");
  expect(() => verifyDecisions(item, entries)).not.toThrow();
  const prompt = entries.findLastIndex(
    (entry) => entry.source === "step" && entry.name === "send prompt",
  );
  const atMs = entries[prompt]!.atMs;
  entries.splice(
    prompt,
    0,
    { source: "status", name: "running", atMs },
    { source: "status", name: "ready", atMs },
  );
  expect(() => verifyDecisions(item, entries)).toThrow("phantom turn on Codex resume");
});

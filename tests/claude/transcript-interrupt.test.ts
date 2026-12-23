/** Only Claude-owned interrupt metadata can end the current turn (PRD §5.3). */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { isClaudeInterruptRecord } from "../../src/claude/transcript/interrupt.ts";
import { isRecord } from "../../src/core/predicates.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";

test.each([
  undefined,
  { type: "assistant", cutByPersonsStop: true },
  { type: "user", isSidechain: true, cutByPersonsStop: true },
  { type: "user", interruptedMessageId: "quoted" },
  { type: "user", rowSource: "harness" },
  { type: "user", rowSource: "harness", message: { content: "text" } },
  { type: "user", rowSource: "harness", isMeta: true, message: { content: [] } },
  { type: "user", message: { content: "[Request interrupted by user]" } },
])("incomplete or foreign evidence cannot end a turn", (item) => {
  expect(isClaudeInterruptRecord(item)).toBe(false);
});

test("Claude's companion tool record confirms an interrupt even when the message row is missing", () => {
  expect(isClaudeInterruptRecord({ type: "user", cutByPersonsStop: true })).toBe(true);
});

test.each([
  "off",
  "on",
])("the recorded harness interrupt is recognized with Code Mode %s", (mode) => {
  const capture = new URL(
    `../fixtures/claude-2.1.341/signals/esc-interrupt.code-mode-${mode}.jsonl`,
    import.meta.url,
  );
  const entries: unknown[] = readFileSync(capture, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  const records = entries
    .filter(isSurveyEntry)
    .filter((entry) => entry.source === "log")
    .map((entry) => entry.detail);
  const interrupt = records.find(
    (row) => isRecord(row) && row["interruptedMessageId"] !== undefined,
  );
  expect(isClaudeInterruptRecord(interrupt)).toBe(true);
});

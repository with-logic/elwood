/**
 * Codex 0.175.0 carries a footer's ` · ` separator to the next row with the item after it
 * (C-CODEX-26), which for a model that is not a GPT name moves the directory that anchors its
 * status row (C-CODEX-28). Built frames at the boundary, in both directions; the real
 * captures are in `wrapped-footer-captures.test.ts`.
 */
import { expect, test } from "vitest";
import {
  codexComposerClearance,
  codexReadinessEvidence,
} from "../../../src/codex/screen/clearance.ts";

/** Both 38 columns, as Codex 0.175.0 drew them at 40 columns. */
const gptStatus = "  gpt-elwood-nonexistent-model default";
const otherStatus = "  elwood-footer-model-nonexist default";

function screen(footer: readonly string[]): string {
  return ["• reply text", "", "› Ask Codex to do anything", "", ...footer].join("\n");
}
const verdict = (footer: readonly string[], cols: number) => [
  codexReadinessEvidence(screen(footer), cols),
  codexComposerClearance(screen(footer), { cols }),
];
const accepted = (footer: readonly string[], cols: number) => verdict(footer, cols).every(Boolean);
const refused = (footer: readonly string[], cols: number) => !verdict(footer, cols).some(Boolean);

test.each([
  ["a GPT name", gptStatus],
  ["a name that is not a GPT name", otherStatus],
])("C-CODEX-26 C-CODEX-28 a separator and the word after it that fit were not moved, after %s", (_, status) => {
  expect(status).toHaveLength(38);
  // `· ~/abc` is 7 columns: 38 + 1 + 7 = 46, all of a 46-column row.
  expect(refused([status, "  · ~/abc"], 46)).toBe(true);
  // One column less could not have held it, so the width cut the row and the separator moved.
  // The bare `·` would measure 38 + 1 + 1 = 40, which fits 45: not a cut.
  expect(accepted([status, "  · ~/abc"], 45)).toBe(true);
});

test.each([
  "  · priority high",
  "  · docs/readme",
  "  ·/private/var",
])("C-CODEX-28 a carried row that is not an absolute directory, %j, does not anchor the status row", (carried) => {
  expect(refused([otherStatus, carried], 40)).toBe(true);
});

test("C-CODEX-28 a GPT name proves its own row, so a cut continuation reads beneath it", () => {
  expect(accepted([gptStatus, "  · priority high"], 40)).toBe(true);
});

test("C-CODEX-28 a name that is not a GPT name with nothing carried is not a status row", () => {
  expect(refused([otherStatus], 40)).toBe(true);
  expect(refused([otherStatus, ""], 40)).toBe(true);
});

test.each([
  ["U+2028 LINE SEPARATOR", "\u2028"],
  ["U+2029 PARAGRAPH SEPARATOR", "\u2029"],
])("C-CODEX-26 a %s in a continuation row does not make the whole row its first word", (_, separator) => {
  // `ab` fits beside the 22-column status row, so the width did not cut it.
  const row = `  ab${separator}cdefghijklmnopqrstuvwxyz`;
  expect(refused(["  gpt-5 default · /tmp", row], 40)).toBe(true);
});

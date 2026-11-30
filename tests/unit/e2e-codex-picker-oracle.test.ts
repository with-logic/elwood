/**
 * The real-Codex e2e oracle (`tests/e2e/codex-picker-oracle.ts`) reads captured pickers on
 * its own: Codex 0.172.0's unnumbered row 10 by position, and Codex 0.169.0's numbered
 * `10.` row by its number (PRD §5.7, C-API-23, C-API-24).
 */
import { expect, test } from "vitest";
import { nativeFrame } from "../e2e/codex-picker-oracle.ts";
import { capturedFrame, capturedWalk } from "../helpers/captured-frames.ts";

const bottomStep = capturedWalk("codex-0.172.0/model-picker/walk-down-from-top").steps.at(-1);
if (bottomStep === undefined) throw new Error("Codex picker walk fixture has no bottom step");
const bottom172 = bottomStep.frame;
const labels = [
  "GPT-6.1 Terra",
  "GPT-6.1-Sol",
  "GPT-6-Astra",
  "GPT-6-Sol",
  "GPT-6-Luna",
  "GPT-5.6-Sol",
  "GPT-5.6-Terra",
  "GPT-5.6-Luna",
];
const rows = labels.map((label, index) => ({ number: index + 3, label }));

test.each([
  ["Codex 0.172.0's unnumbered row 10, selected", bottom172, 10],
  [
    "Codex 0.172.0's unnumbered row 10, unselected",
    capturedFrame("codex-0.172.0/model-picker/row-ten-unselected"),
    9,
  ],
  ["Codex 0.169.0's numbered row 10", capturedFrame("codex-0.169.0/model-picker/bottom"), 10],
] as const)("C-API-23 the e2e oracle reads %s", (_layout, frame, cursor) => {
  expect(nativeFrame(frame)).toEqual({ rows, cursor, below: false });
});

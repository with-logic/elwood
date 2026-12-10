/**
 * A turn interrupted before Codex wrote anything leaves only its `■ Conversation interrupted`
 * banner beneath the wrapped prompt. The prompt is history, not a menu, so the composer below is
 * empty input and clears a question's input hold (PRD §5.3, C-API-56, C-ATTN-02).
 */
import { expect, test } from "vitest";
import {
  codexComposerRowsEmpty,
  hasNativeDialogEvidence,
} from "../../../src/codex/screen/clearance.ts";
import { capturedFrame } from "../../helpers/captured-frames.ts";

const rows = capturedFrame("codex-0.174.0/composer/interrupted-question-70").trimEnd().split("\n");
const composer = rows.findLastIndex((row) => row.startsWith("› "));

test("C-API-56 C-ATTN-02 the composer under an interrupted question is empty input", () => {
  expect(rows[composer]).toBe("› Ask Codex to do anything");
  expect(hasNativeDialogEvidence(rows.slice(0, composer), true)).toBe(false);
  expect(codexComposerRowsEmpty(rows, { cursorRow: composer, cols: 70 })).toBe(true);
});

test("C-API-56 C-ATTN-02 the banner ends the prompt above it, not a dialog beneath it", () => {
  const approval = ["■ Conversation interrupted", "  2. Yes, and don't ask again for this command"];
  expect(hasNativeDialogEvidence(approval, true)).toBe(true);
});

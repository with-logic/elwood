/** Contracts for normalized native switch text and hook ownership (PRD §5.3, C-ATTN-04). */
import { expect, test } from "vitest";
import {
  quotesTheTitle,
  switchHookInView,
  switchSubject,
} from "../../src/claude/models/switch-title.ts";
import { firstFailedScreenPart, normalizedScreenText } from "../../src/core/screen-text.ts";

test("C-ATTN-04 normalized screen text keeps punctuation across word wraps", () => {
  expect(normalizedScreenText("   Re-READ  on\n  your\tnext message. ")).toBe(
    "re-read on your next message.",
  );
  const parts = [
    ["enter", /^press enter/],
    ["confirm", / to confirm$/],
  ] as const;
  expect(firstFailedScreenPart("PRESS  ENTER\nTO CONFIRM", parts)).toBeUndefined();
  expect(firstFailedScreenPart("Press Enter", parts)).toBe("confirm");
});

test("C-ATTN-04 native switch titles and hook ownership are bounded to their rows", () => {
  expect(switchSubject(" SWITCH model? ")).toBe("model");
  expect(switchSubject("Change  Effort LEVEL?")).toBe("effort level");
  expect(switchSubject("About Switch model?")).toBeUndefined();
  const quote = [
    "⏺ It showed:",
    "Switch model?",
    "A PreModelSwitch hook asked you to confirm",
    "Switch model?",
  ];
  expect(quotesTheTitle(quote, 1)).toBe(true);
  expect(switchHookInView(quote, 3)).toBe(false);
  expect(switchHookInView(quote.slice(1), 2)).toBe(true);
});

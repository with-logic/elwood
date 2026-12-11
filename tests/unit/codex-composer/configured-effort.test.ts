/** Codex 0.172 readiness waits for the requested effort's label on its footer (PRD §5.3, C-API-28). */
import { expect, test } from "vitest";
import { codexReadinessEvidence } from "../../../src/codex/screen/clearance.ts";
import { classifyCodexFooter, codexFooterShowsEffort } from "../../../src/codex/screen/footer.ts";
import { codexReasoningEfforts } from "../../../src/core/reasoning-effort.ts";
import { codexPlanModeFooters172 } from "../../fixtures/codex-footer-captures/0.172.ts";
import { capturedFrame } from "../../helpers/captured-frames.ts";

const effortDefault = capturedFrame("codex-0.172.0/boot/effort-default");
const effortLow = capturedFrame("codex-0.172.0/boot/effort-low");
const cols = 140;

test("C-API-28 a requested effort holds readiness until Codex 0.172 shows it on the footer", () => {
  expect(codexReadinessEvidence(effortDefault, cols)).toBe(true);
  expect(codexReadinessEvidence(effortDefault, cols, "none")).toBe(true);
  expect(codexReadinessEvidence(effortDefault, cols, "low")).toBe(false);
  expect(codexReadinessEvidence(effortLow, cols, "low")).toBe(true);
});

test("C-API-28 the applied effort keeps its canonical label across case changes", () => {
  const frame = effortLow.replace("GPT-6-Luna low", "GPT-6-Luna LOW");
  expect(codexReadinessEvidence(frame, cols, "low")).toBe(true);
  expect(classifyCodexFooter(["  GPT-6-Luna LOW"], cols)).toEqual({
    hasStatus: true,
    effortLabel: "low",
  });
});

test.each([
  ["a tier badge", "  GPT-6-Luna default fast"],
  ["no model", "  default · /tmp/elwood-boot-CAPTURE"],
])("C-API-28 a default footer with %s still holds a requested effort", (_shape, row) => {
  const frame = effortDefault.replace(/^ {2}GPT-6-Luna default$/m, row);
  expect(codexReadinessEvidence(frame, cols)).toBe(true);
  expect(codexReadinessEvidence(frame, cols, "low")).toBe(false);
});

test.each([
  [
    "an uppercase service tier",
    "codex-0.170.0/xhigh-fast-composer",
    "xhigh fast",
    "xhigh FAST",
    "xhigh",
  ],
  [
    "a re-spaced Plan suffix",
    "codex-0.163.0/questions/blocking-completed",
    "Plan mode (⇧tab to cycle)",
    "PLAN   MODE (⇧TAB  TO   CYCLE)",
    "medium",
  ],
])("C-API-28 Codex classifies %s and recognizes readiness", (_, capture, original, display, effort) => {
  const text = capturedFrame(capture).replace(original, display);
  const rows = text.split("\n");
  const composer = rows.findLastIndex((row) => row.startsWith("› Ask Codex"));
  expect(text).toContain(display);
  expect(classifyCodexFooter(rows.slice(composer + 1), cols)).toEqual({
    hasStatus: true,
    effortLabel: effort,
  });
  expect(codexReadinessEvidence(text, cols, "low")).toBe(true);
});

test.each(
  codexPlanModeFooters172.map(({ cols, rows }) => ({ cols, frame: rows.join("\n") })),
)("C-API-28 a captured Plan-mode footer at $cols columns shows an applied effort", ({
  cols,
  frame,
}) => {
  expect(codexReadinessEvidence(frame, cols, "low")).toBe(true);
});

test("C-API-28 the footer reports its effort label with or without a model", () => {
  const hint = "  ← for agents · ? for shortcuts";
  expect(classifyCodexFooter(["  GPT-6-Luna default", hint], cols)).toEqual({
    hasStatus: true,
    effortLabel: "default",
  });
  expect(classifyCodexFooter(["  high · ~/project", hint], cols)).toEqual({
    hasStatus: true,
    effortLabel: "high",
  });
  expect(classifyCodexFooter([hint], cols)).toEqual({ hasStatus: false });
  expect(classifyCodexFooter(["  high", hint], cols)).toBeUndefined();
});

test.each(
  codexReasoningEfforts,
)("C-API-28 a requested effort %s leaves a footer label other than default", (effort) => {
  expect(codexFooterShowsEffort(effort)).toBe(effort !== "none");
});

test("C-API-28 with no requested effort the footer label stays default", () => {
  expect(codexFooterShowsEffort(undefined)).toBe(false);
});

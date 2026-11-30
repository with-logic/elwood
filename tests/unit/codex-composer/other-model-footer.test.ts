/**
 * A Codex status footer whose model is not a GPT name, such as a custom provider's
 * (PRD §5.3, C-CODEX-28). The name counts with its directory on the row, the way a bare
 * effort word does; without it, an indented row that ends in an effort word proves nothing.
 */
import { expect, test } from "vitest";
import { codexReadinessEvidence } from "../../../src/codex/screen/clearance.ts";

const composer = "› Ask Codex to do anything";
const hint = "  ← for agents · ? for shortcuts";
const frame = (...rows: readonly string[]) => [composer, "", ...rows, hint].join("\n");

test.each([
  ["a model no catalog lists", "  elwood-footer-model default · /tmp/elwood_e2e_codex-CAPTURE"],
  ["a provider's dotted name", "  llama3.2 low · ~/src/project"],
  ["a tagged name", "  qwen2.5-coder:7b high · /tmp/project"],
  ["a namespaced name", "  openai/gpt-oss-120b medium · /tmp/project"],
  ["a fast tier badge", "  llama3.2 xhigh fast · /tmp/project"],
  ["a Windows path", "  llama3.2 max · C:\\Users\\project"],
])("C-CODEX-28 %s with its directory proves a configured composer", (_shape, status) => {
  expect(codexReadinessEvidence(frame(status))).toBe(true);
});

test.each([
  ["no directory", "  llama3.2 default"],
  ["a composer row that ends in an effort word", "  priority high"],
  ["a name with a space", "  two words low · /tmp/project"],
  ["a bullet", "  • llama3.2 default · /tmp/project"],
  ["a warning", "  ⚠ llama3.2 default · /tmp/project"],
  ["a slash command", "  /model low · /tmp/project"],
  ["a word that is not an effort", "  llama3.2 quick · /tmp/project"],
  ["two spaces after the name", "  llama3.2  default · /tmp/project"],
  ["a deeper indent", "   llama3.2 default · /tmp/project"],
  ["a relative directory", "  llama3.2 default · tmp/project"],
])("C-CODEX-28 a non-GPT row with %s is not a status footer", (_shape, row) => {
  expect(codexReadinessEvidence(frame(row))).toBe(false);
});

test("C-CODEX-28 C-CODEX-26 a wrapped footer with a non-GPT name reads at the width that cut it", () => {
  const first = "  llama3.2 default · /tmp/elwood_e2e_codex-CAPTURE/workspace/";
  const rest = "  nested-directory/checkout";
  const wrapped = frame(first, rest);
  expect(codexReadinessEvidence(wrapped, first.length)).toBe(true);
  // Wide enough for the next word, the row was not cut: the continuation is not footer text.
  expect(codexReadinessEvidence(wrapped, 160)).toBe(false);
});

test("C-CODEX-28 a requested effort still waits for its label on a non-GPT footer", () => {
  expect(codexReadinessEvidence(frame("  llama3.2 default · /tmp/project"), undefined, "low")).toBe(
    false,
  );
  expect(codexReadinessEvidence(frame("  llama3.2 low · /tmp/project"), undefined, "low")).toBe(
    true,
  );
});

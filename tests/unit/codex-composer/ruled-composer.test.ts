/**
 * Real Codex 0.174.0 composers between `─` rules (PRD §5.3, C-CODEX-29). The rule beneath the
 * composer is footer chrome only as the first row beneath it, only as `─`, and only at the
 * width of the terminal that drew it.
 */
import { expect, test } from "vitest";
import {
  codexComposerClearance,
  codexComposerRowsClearance,
  codexReadinessEvidence,
} from "../../../src/codex/screen/clearance.ts";
import { codexEmptyInputMatcherFor } from "../../../src/codex/screen/empty-input.ts";
import { liveCodexClearance } from "../../../src/codex/screen/live-clearance.ts";
import { codexUnconfiguredComposerVisible } from "../../../src/codex/update/repaint.ts";
import { createHeadlessTerminal } from "../../../src/terminal/headless.ts";
import { codexTty } from "../../fixtures/trust-composer.ts";
import { capturedFrame } from "../../helpers/captured-frames.ts";

const capture = (name: string) => capturedFrame(`codex-0.174.0/composer/${name}`).trimEnd();
const composerRow = (rows: readonly string[]) => rows.findLastIndex((row) => /^› /.test(row));
/** Live clearance's reading of `text`: the composer row is the cursor's, at `cols` columns. */
const liveClear = (text: string, cols?: number) => {
  const rows = text.split("\n");
  return codexComposerRowsClearance(rows, { cursorRow: composerRow(rows), cols });
};

const configured = [
  ["idle-70", 70],
  ["idle-50", 50],
  ["after-turn-70", 70],
  ["after-turn-40", 40],
  ["interrupted-70", 70],
] as const;

test.each(
  configured,
)("C-CODEX-29 the 0.174.0 composer %s is ready and clear at %i columns", (name, cols) => {
  const text = capture(name);
  expect(codexReadinessEvidence(text, cols)).toBe(true);
  expect(liveClear(text, cols)).toBe(true);
});

test.each([
  ["idle-70", 70],
  ["idle-50", 50],
] as const)("C-CODEX-29 the 0.174.0 composer %s clears from its text and width", (name, cols) => {
  expect(codexComposerClearance(capture(name), { cols })).toBe(true);
});

test.each(
  configured.flatMap(([name, cols]) =>
    [undefined, cols - 1, cols + 1].map((other) => [name, cols, other] as const),
  ),
)("C-CODEX-29 the rule beneath %s (%i columns) is not chrome at %s columns", (name, _cols, other) => {
  const text = capture(name);
  expect(codexReadinessEvidence(text, other)).toBe(false);
  expect(liveClear(text, other)).toBe(false);
});

const idle = capture("idle-70").split("\n");
const at = composerRow(idle);
const rule = "─".repeat(70);
/** The idle capture with the rows beneath its composer replaced by `below`. */
const withBelow = (below: readonly string[]) => [...idle.slice(0, at + 1), ...below].join("\n");
const [, status, continued, hint, ...extra] = idle.slice(at + 1);
if (status === undefined || continued === undefined || hint === undefined || extra.length > 0)
  throw new Error("idle-70 no longer has status, continuation and hint rows beneath its rule");

test("C-CODEX-29 an unsent draft between the rules is Codex's composer but never clear", () => {
  const typed = capture("typed-70");
  expect(codexReadinessEvidence(typed, 70)).toBe(true);
  expect(liveClear(typed, 70)).toBe(false);
});

test("C-CODEX-29 the rule takes the place of the blank row 0.173.0 draws beneath the composer", () => {
  expect(idle[at + 1]).toBe(rule);
  expect(withBelow([rule, status, continued, hint])).toBe(idle.join("\n"));
  expect(codexReadinessEvidence(withBelow(["", status, continued, hint]), 70)).toBe(true);
});

test.each([
  ["hyphens", "-".repeat(70)],
  ["a heavy rule", "━".repeat(70)],
  ["a rule one column short", "─".repeat(69)],
  ["an indented rule", ` ${"─".repeat(69)}`],
  ["a rule with text", `${"─".repeat(64)} notes`],
])("C-CODEX-29 %s beneath the composer is not Codex's rule", (_name, row) => {
  const text = withBelow([row, status, continued, hint]);
  expect(codexReadinessEvidence(text, 70)).toBe(false);
  expect(liveClear(text, 70)).toBe(false);
});

test.each([
  ["a second rule", [rule, rule, status, continued, hint]],
  ["a rule after a blank row", ["", rule, status, continued, hint]],
  ["a rule beneath the status rows", [status, continued, rule, hint]],
  ["a rule beneath the hint", [rule, status, continued, hint, rule]],
])("C-CODEX-29 only the first row beneath the composer can be the rule: %s", (_name, below) => {
  const text = withBelow(below);
  expect(codexReadinessEvidence(text, 70)).toBe(false);
  expect(liveClear(text, 70)).toBe(false);
});

test("C-CODEX-29 the rule above the composer is not needed and is not dialog evidence", () => {
  const above = idle.slice(0, at);
  expect(above.at(-1)).toBe(rule);
  const withoutAbove = [...above.slice(0, -1), ...idle.slice(at)].join("\n");
  expect(liveClear(withoutAbove, 70)).toBe(true);
  expect(liveClear(idle.join("\n"), 70)).toBe(true);
});

test("C-CODEX-29 C-CODEX-27 the 0.174.0 boot composer is unconfigured only at its width", () => {
  const boot = capture("boot-70");
  expect(codexUnconfiguredComposerVisible(boot, 70)).toBe(true);
  expect(codexUnconfiguredComposerVisible(boot)).toBe(false);
  expect(codexUnconfiguredComposerVisible(boot, 71)).toBe(false);
  expect(codexReadinessEvidence(boot, 70)).toBe(false);
  expect(liveClear(boot, 70)).toBe(false);
});

test("C-CODEX-29 live clearance clears a painted 0.174.0 composer and reads its width", async () => {
  const terminal = createHeadlessTerminal({ cols: 70, rows: idle.length }, () => undefined);
  const clear = liveCodexClearance(() => terminal);
  try {
    await terminal.writeOutput(codexTty(idle.join("\n")));
    expect(clear.cols()).toBe(70);
    expect(clear(terminal.snapshot().text)).toBe(true);
  } finally {
    terminal.dispose();
  }
});

test("C-CODEX-29 C-PTY-09 a widened pane Codex has not repainted keeps its rule's drawn width", async () => {
  const afterTurn = capture("after-turn-70");
  const terminal = createHeadlessTerminal({ cols: 70, rows: 30 }, () => undefined);
  const clear = liveCodexClearance(() => terminal);
  const empty = codexEmptyInputMatcherFor(terminal);
  try {
    await terminal.writeOutput(codexTty(afterTurn));
    terminal.resize({ cols: 71, rows: 30 });
    await terminal.settled();
    const frame = terminal.snapshot();
    expect(frame.cols).toBe(71);
    expect(clear.cols(), "the rows are still the ones Codex drew at 70 columns").toBe(70);
    expect(codexReadinessEvidence(frame.text, clear.cols())).toBe(true);
    expect(clear(frame.text)).toBe(true);
    expect(empty(frame.lines, frame.cursorY)).toBe(true);
  } finally {
    terminal.dispose();
  }
});

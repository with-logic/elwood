/**
 * While a reply streams, real Codex 0.174.0 draws no working row: its hint row says
 * `← for agents · esc to interrupt`, beside a warnings badge it shortens to `⚠ 3` at 40
 * columns. That composer is empty but not idle (PRD §5.3, C-CODEX-29, C-TURN-01).
 */
import { expect, test } from "vitest";
import {
  codexComposerRowsClearance,
  codexComposerRowsEmpty,
  codexReadinessEvidence,
} from "../../../src/codex/screen/clearance.ts";
import { codexScreenFactTable } from "../../../src/codex/screen-table.ts";
import { readScreenFacts } from "../../../src/core/screen-facts.ts";
import { capturedFrame } from "../../helpers/captured-frames.ts";

const capture = (name: string) => capturedFrame(`codex-0.174.0/composer/${name}`).trimEnd();
const geometry = (rows: readonly string[], cols: number) => ({
  cursorRow: rows.findLastIndex((row) => /^› /.test(row)),
  cols,
});
const facts = (text: string) => readScreenFacts(codexScreenFactTable, { text, title: "" });

test.each([
  ["streaming-70", 70],
  ["streaming-40", 40],
] as const)("C-CODEX-29 C-TURN-01 the streaming composer %s is empty but working", (name, cols) => {
  const text = capture(name);
  const rows = text.split("\n");
  expect(rows.some((row) => /^• Working/.test(row))).toBe(false);
  expect(codexReadinessEvidence(text, cols)).toBe(true);
  expect(codexComposerRowsEmpty(rows, geometry(rows, cols))).toBe(true);
  expect(codexComposerRowsClearance(rows, geometry(rows, cols))).toBe(false);
  const reading = facts(text);
  expect(reading.facts.working_visible).toBe(true);
  expect(reading.matched.map((rule) => rule.id)).toContain("codex-working-hint");
});

test("C-CODEX-29 a streaming hint and warnings badge keep their meaning across case and spacing changes", () => {
  const text = capture("streaming-70")
    .replace("for agents · esc to interrupt", "For Agents · ESC   TO Interrupt")
    .replace("warnings · f2 to view", "WARNINGS · F2 TO   VIEW");
  const rows = text.split("\n");
  expect(facts(text).facts.working_visible).toBe(true);
  expect(codexReadinessEvidence(text, 70)).toBe(true);
  expect(codexComposerRowsClearance(rows, geometry(rows, 70))).toBe(false);
});

test("C-CODEX-29 the working row Codex 0.174.0 draws before the reply is still work", () => {
  const text = capture("working-70");
  const rows = text.split("\n");
  expect(codexComposerRowsEmpty(rows, geometry(rows, 70))).toBe(true);
  expect(codexComposerRowsClearance(rows, geometry(rows, 70))).toBe(false);
  expect(facts(text).matched.map((rule) => rule.id)).toContain("codex-working-spinner");
});

test.each([
  "after-turn-70",
  "interrupted-70",
])("C-CODEX-29 C-TURN-01 the hint is back to shortcuts on %s: no work", (name) => {
  expect(facts(capture(name)).facts.working_visible).toBe(false);
});

const streaming = capture("streaming-40").split("\n");
const hintAt = streaming.length - 1;
const withHint = (hint: string) => [...streaming.slice(0, hintAt), hint].join("\n");

test.each([
  ["no badge", "  ← for agents · esc to interrupt"],
  ["no indent", "← for agents · esc to interrupt"],
  ["trailing spaces", "  ← for agents · esc to interrupt     "],
  ["one space before the badge", "  ← for agents · esc to interrupt ⚠ 3"],
  ["the short badge", "  ← for agents · esc to interrupt        ⚠ 3 · f2"],
  ["the long badge", "  ← for agents · esc to interrupt  ⚠ 12 warnings · f2 to view"],
])("C-CODEX-29 the streaming hint with %s is footer chrome and work", (_name, hint) => {
  const text = withHint(hint);
  expect(codexReadinessEvidence(text, 40)).toBe(true);
  expect(codexComposerRowsEmpty(text.split("\n"), geometry(streaming, 40))).toBe(true);
  expect(facts(text).facts.working_visible).toBe(true);
});

test.each([
  ["a hint with more words", "  ← for agents · esc to interrupt now"],
  ["a hint with more words after two spaces", "  ← for agents · esc to interrupt  now"],
  ["a hint without its agents link", "  esc to interrupt   ⚠ 3"],
  ["a deeper indent", "    ← for agents · esc to interrupt"],
  ["a badge of no warnings", "  ← for agents · esc to interrupt   ⚠ 0"],
  ["a badge with words but no f2", "  ← for agents · esc to interrupt   ⚠ 3 warnings"],
])("C-CODEX-29 C-TURN-01 %s is neither the streaming footer nor work", (_name, hint) => {
  const text = withHint(hint);
  expect(codexReadinessEvidence(text, 40)).toBe(false);
  expect(codexComposerRowsEmpty(text.split("\n"), geometry(streaming, 40))).toBe(false);
  expect(facts(text).facts.working_visible).toBe(false);
});

// Codex indents a reply's or a prompt's later rows by two spaces, so a reply can draw the
// hint's exact words; above the composer they are transcript, not Codex's footer.
const idle = capture("idle-70").split("\n");
const composerAt = idle.findLastIndex((row) => /^› /.test(row));
const quoting = [
  ...idle.slice(0, composerAt - 1),
  "• Its footer read:",
  "  ← for agents · esc to interrupt",
  ...idle.slice(composerAt - 1),
];

test("C-CODEX-29 C-TURN-01 a full viewport's blank rows beneath the streaming hint keep it work", () => {
  // A live snapshot keeps every viewport row; Codex leaves those below its hint row blank.
  const rows = [...capture("streaming-70").split("\n"), "", "", "   "];
  const text = rows.join("\n");
  expect(rows.at(-1)?.trim()).toBe("");
  expect(facts(text).facts.working_visible).toBe(true);
  expect(codexComposerRowsClearance(rows, geometry(rows, 70))).toBe(false);
});

test("C-CODEX-29 C-TURN-01 a reply quoting the streaming hint above the composer is not work", () => {
  const text = quoting.join("\n");
  expect(facts(text).facts.working_visible).toBe(false);
  expect(codexComposerRowsClearance(quoting, geometry(quoting, 70))).toBe(true);
});

// Codex 0.174 draws the bare `⚠ N` only beside its streaming hint, never on another row.
const afterTurn = capture("after-turn-70").split("\n");
const badgedHint = afterTurn.at(-1) ?? "";
const withLastRow = (row: string) => [...afterTurn.slice(0, -1), row];

test("C-CODEX-29 the captured after-turn footer, with its full badge, is native", () => {
  expect(badgedHint).toMatch(/ {2}⚠ 3 warnings · f2 to view$/);
  expect(codexReadinessEvidence(afterTurn.join("\n"), 70)).toBe(true);
  expect(codexComposerRowsClearance(afterTurn, geometry(afterTurn, 70))).toBe(true);
});

test.each([
  ["the shortcuts hint", badgedHint.replace(/⚠ 3 .*$/, "⚠ 3")],
  ["no hint", badgedHint.replace(/^.*?(?= {2}⚠)/, "").replace(/⚠ 3 .*$/, "⚠ 3")],
])("C-CODEX-29 a bare warnings badge beside %s is no native footer", (_name, row) => {
  const rows = withLastRow(row);
  expect(row).toMatch(/\S {2,}⚠ 3$|^ +⚠ 3$/);
  expect(codexReadinessEvidence(rows.join("\n"), 70)).toBe(false);
  expect(codexComposerRowsClearance(rows, geometry(rows, 70))).toBe(false);
});

/**
 * Claude 2.1.341's model picker (C-API-23/24/55): its key hints open with `↑/↓ to navigate`, in
 * lower case, and its fast-mode notice names the current model. Those clauses are Claude's
 * own: neither Codex's footer nor Claude's question dialog reads as a picker because of them.
 */
import { expect, test } from "vitest";
import { claudeModelPicker } from "../../../src/claude/model-picker.ts";
import { claudeViewportGrammar } from "../../../src/claude/models/grammar.ts";
import { codexViewportGrammar } from "../../../src/codex/models/grammar.ts";
import { isModelFooter } from "../../../src/core/models/hints.ts";
import { capturedFrame } from "../../helpers/captured-frames.ts";

const capture = (name: string) => capturedFrame(`claude-2.1.341/model-picker/${name}`).trimEnd();
const tall = capture("tall-opening");
const short = capture("short-opening");
const model = (absoluteRowNumber: number, id: string) => ({
  kind: "model",
  row: { absoluteRowNumber, option: { id } },
});
const disclosure = (expanded: boolean) => ({ kind: "disclosure", expanded });

test.each([
  [
    "tall-opening",
    { offset: 0, remainingBelow: 0, cursorItemIndex: 2 },
    6,
    model(3, "claude-fable-5-2"),
  ],
  [
    "short-opening",
    { offset: 2, remainingBelow: 3, cursorItemIndex: 0 },
    1,
    model(3, "claude-fable-5-2"),
  ],
  ["tall-disclosure", { offset: 0, remainingBelow: 0, cursorItemIndex: 5 }, 6, disclosure(false)],
  [
    "tall-expanded-selected",
    { offset: 0, remainingBelow: 4, cursorItemIndex: 5 },
    11,
    disclosure(true),
  ],
  [
    "tall-expanded-scrolled",
    { offset: 1, remainingBelow: 3, cursorItemIndex: 10 },
    11,
    model(11, "claude-opus-4-8"),
  ],
  [
    "tall-opus-5",
    { offset: 0, remainingBelow: 0, cursorItemIndex: 5 },
    7,
    model(6, "claude-opus-5"),
  ],
] as const)("C-API-24 reads Claude 2.1.341's %s picker", (name, position, itemCount, cursorItem) => {
  const text = capture(name);
  expect(claudeModelPicker.activeDialog(text, { opened: false })).toBeUndefined();
  expect(claudeModelPicker.activeDialog(text, { opened: true })).toBe("picker");
  expect(claudeModelPicker.isOwnPickerWindow(text, { opened: true })).toBe(true);
  const viewport = claudeModelPicker.parse(text).viewport;
  expect(viewport).toMatchObject(position);
  expect(viewport?.items).toHaveLength(itemCount);
  expect(viewport?.items[position.cursorItemIndex]).toMatchObject(cursorItem);
});

const noticeCases = [
  ["Opus", "(Opus 5.5)."],
  ["Sonnet", "(Sonnet 5.5)."],
  ["a family of two words", "(Claude Fable 5.2)."],
].flatMap(([name, noticeSuffix]) =>
  [
    ["tall", tall],
    ["short", short],
  ].map(([size, frame]) => [
    name,
    size,
    (frame as string).replace("(Fable 5.2).", noticeSuffix as string),
  ]),
);

test.each(
  noticeCases,
)("C-API-24 reads the fast-mode notice naming %s in the %s picker", (_name, _size, text) => {
  expect(claudeModelPicker.activeDialog(text as string, { opened: true })).toBe("picker");
});

test.each([
  ["prose in place of a model", short.replace("(Fable 5.2).", "(see the docs)."), false],
  ["no model", short.replace(" (Fable 5.2).", "."), false],
  ["an unknown key hint", tall.replace("↑/↓ to navigate", "↑/↓ to wander"), true],
] as const)("C-API-24 does not navigate a 2.1.341 picker with %s", (_name, text, cleanup) => {
  expect(claudeModelPicker.activeDialog(text, { opened: true })).toBeUndefined();
  expect(claudeModelPicker.isOwnPickerWindow(text, { opened: true })).toBe(cleanup);
  expect(claudeModelPicker.isCandidate(text)).toBe(false);
});

/** Every frame the hint row paints through, from its first glyph to one short of complete. */
const paintingPrefixes = ["tall-opening", "tall-disclosure", "tall-expanded-selected"].flatMap(
  (name) => {
    const text = capture(name);
    const first = text.lastIndexOf("↑/↓") + 1;
    return Array.from({ length: text.length - first }, (_, index) => [
      name,
      text.slice(0, first + index),
    ]);
  },
);

test.each(
  paintingPrefixes,
)("C-API-55 holds a painting prefix of 2.1.341's %s hint row: %j", (_name, prefix) => {
  expect(claudeModelPicker.isCandidate(prefix as string)).toBe(true);
  expect(claudeModelPicker.activeDialog(prefix as string, { opened: true })).toBeUndefined();
});

test.each([
  ["Codex's footer", "  ↑/↓ to navigate · enter select · esc back", codexViewportGrammar],
  [
    "Claude's question dialog",
    "Enter to select · ↑/↓ to navigate · Esc to cancel",
    claudeViewportGrammar,
  ],
] as const)("C-API-24 does not read %s as a model footer", (_name, line, grammar) => {
  expect(isModelFooter(line, grammar)).toBe(false);
});

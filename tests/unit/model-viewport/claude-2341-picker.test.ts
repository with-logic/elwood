/**
 * Claude 2.1.341's model picker (C-API-23/24/55): its key hints open with `↑/↓ to navigate`, in
 * lower case, and its fast-mode notice names the current model, whatever its family.
 */
import { expect, test } from "vitest";
import { claudeModelPicker } from "../../../src/claude/model-picker.ts";
import { capturedFrame } from "../../helpers/captured-frames.ts";

const capture = (name: string) => capturedFrame(`claude-2.1.341/model-picker/${name}`).trimEnd();
const tall = capture("tall-opening");
const short = capture("short-opening");
const disclosure = capture("tall-disclosure");
const expanded = capture("tall-walk-expanded");

test.each([
  ["tall-opening", tall, { offset: 0, remainingBelow: 0, cursorItemIndex: 2 }, 6],
  ["short-opening", short, { offset: 2, remainingBelow: 3, cursorItemIndex: 0 }, 1],
] as const)("C-API-24 reads Claude 2.1.341's %s picker", (_name, text, position, items) => {
  expect(claudeModelPicker.activeDialog(text, { opened: false })).toBeUndefined();
  expect(claudeModelPicker.activeDialog(text, { opened: true })).toBe("picker");
  expect(claudeModelPicker.isOwnPickerWindow(text, { opened: true })).toBe(true);
  const viewport = claudeModelPicker.parse(text).viewport;
  expect(viewport).toMatchObject(position);
  expect(viewport?.items).toHaveLength(items);
  expect(viewport?.items[viewport.cursorItemIndex]).toMatchObject({ kind: "model" });
});

test("C-API-24 reads 2.1.341's lower-case hint on its selected, collapsed disclosure", () => {
  expect(disclosure).toContain("enter to expand");
  expect(claudeModelPicker.activeDialog(disclosure, { opened: true })).toBe("picker");
  const viewport = claudeModelPicker.parse(disclosure).viewport;
  expect(viewport?.items[viewport.cursorItemIndex]).toMatchObject({
    kind: "disclosure",
    expanded: false,
  });
});

test("C-API-24 reads 2.1.341's walk below its expanded disclosure", () => {
  expect(claudeModelPicker.activeDialog(expanded, { opened: true })).toBe("picker");
  const viewport = claudeModelPicker.parse(expanded).viewport;
  expect(viewport).toMatchObject({ offset: 1, remainingBelow: 3 });
  expect(viewport?.items[viewport.cursorItemIndex]).toMatchObject({ kind: "model" });
});

test.each([
  ["Opus", "(Opus 5.5)."],
  ["Sonnet", "(Sonnet 5.5)."],
  ["a family of two words", "(Claude Fable 5.2)."],
])("C-API-24 reads the fast-mode notice naming %s", (_name, model) => {
  const text = short.replace("(Fable 5.2).", model);
  expect(claudeModelPicker.activeDialog(text, { opened: true })).toBe("picker");
});

test.each([
  ["prose in place of a model", short.replace("(Fable 5.2).", "(see the docs).")],
  ["no model", short.replace(" (Fable 5.2).", ".")],
  ["an unknown key hint", tall.replace("↑/↓ to navigate", "↑/↓ to wander")],
  ["the navigate hint alone", tall.replace(/ · s to use.*$/m, "")],
] as const)("C-API-24 does not read a 2.1.341 picker with %s", (_name, text) => {
  expect(claudeModelPicker.activeDialog(text, { opened: true })).toBeUndefined();
  expect(claudeModelPicker.isOwnPickerWindow(text, { opened: true })).toBe(false);
});

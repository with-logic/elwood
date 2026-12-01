/** Real Claude fast-mode notices that can take the last picker row (C-API-23/24/55). */

import { expect, test } from "vitest";
import { claudeModelPicker } from "../../../src/claude/model-picker.ts";
import { capturedFrame } from "../../helpers/captured-frames.ts";

const capture = (name: string) => capturedFrame(`claude-2.1.333/model-picker/${name}`);
const opening = capture("short-opening");

test.each([
  ["short-opening", 0, 5, { kind: "model" }],
  ["short-collapsed", 5, 0, { kind: "disclosure", expanded: false }],
  ["short-expanded", 5, 9, { kind: "disclosure", expanded: true }],
  ["tall-collapsed", 4, 0, { kind: "disclosure", expanded: false }],
] as const)("C-API-24 recognizes the native fast notice in %s", (name, offset, below, item) => {
  const text = capture(name);
  expect(claudeModelPicker.activeDialog(text, { opened: false })).toBeUndefined();
  expect(claudeModelPicker.activeDialog(text, { opened: true })).toBe("picker");
  expect(claudeModelPicker.isOwnPickerWindow(text, { opened: true })).toBe(true);
  const viewport = claudeModelPicker.parse(text).viewport;
  expect(viewport).toMatchObject({ offset, remainingBelow: below });
  expect(viewport?.items[viewport.cursorItemIndex]).toMatchObject(item);
});

test.each([
  [
    "no counted marker beside two items",
    opening.replace("    ↓ 5 more", "    2.  Opus 5.5  Description"),
  ],
  ["invalid count", opening.replace("↓ 5 more", "↓ 0 more")],
  ["no selected item", opening.replace("❯ 1.", "  1.")],
  ["no effort control", opening.replace(/^.*Medium effort.*$/m, "")],
  ["incomplete notice", opening.slice(0, -1)],
  ["blank bottom row", `${opening}\n`],
  ["later native input", `${opening}\n❯ a human prompt`],
  [
    "foreign prose before the notice",
    opening.replace("  Use /fast", "  An agent reply\n  Use /fast"),
  ],
] as const)("C-API-24 does not navigate a fast notice with %s", (_name, text) => {
  expect(claudeModelPicker.activeDialog(text, { opened: true })).toBeUndefined();
});

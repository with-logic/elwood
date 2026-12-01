/** Real Claude fast-mode notices that can take the last picker row (C-API-23/24/55). */

import { expect, onTestFinished, test, vi } from "vitest";
import { claudeModelPicker } from "../../../src/claude/model-picker.ts";
import { setPickerModel } from "../../../src/core/models/picker.ts";
import { capturedFrame } from "../../helpers/captured-frames.ts";
import { closedComposer } from "../../helpers/picker-harness.ts";
import { scripted } from "../scripted-terminal.ts";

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
  ["no rows below an expanded disclosure", capture("short-expanded").replace("    ↓ 9 more", "")],
  ["no effort control", opening.replace(/^.*Medium effort.*$/m, "")],
  ["incomplete notice", opening.slice(0, -1)],
  [
    "duplicated notice",
    opening.replace("  Use /fast", "  Use /fast to turn on fast mode (Opus 5.5).\n  Use /fast"),
  ],
  ["blank bottom row", `${opening}\n`],
  ["later native input", `${opening}\n❯ a human prompt`],
  [
    "foreign prose before the notice",
    opening.replace("  Use /fast", "  An agent reply\n  Use /fast"),
  ],
] as const)("C-API-24 does not navigate a fast notice with %s", (_name, text) => {
  expect(claudeModelPicker.activeDialog(text, { opened: true })).toBeUndefined();
  expect(claudeModelPicker.isOwnPickerWindow(text, { opened: true })).toBe(false);
});

test("C-API-24 a visible extended model vouches for a clipped expanded disclosure", () => {
  const firstExtraModel = capture("short-first-extended").match(/^ {2}❯ (6\..*)$/m)?.[1];
  expect(firstExtraModel).toBeDefined();
  const visible = capture("short-expanded").replace("    ↓ 9 more", `     ${firstExtraModel}`);
  expect(claudeModelPicker.activeDialog(visible, { opened: true })).toBe("picker");
  expect(claudeModelPicker.parse(visible).viewport).toMatchObject({
    items: [{ kind: "disclosure", expanded: true }, { kind: "model" }],
    cursorItemIndex: 0,
    remainingBelow: 0,
  });
});

test("C-API-24 selection waits for the expanded disclosure's count to paint", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const expanded = capture("short-expanded");
  const idle = closedComposer(claudeModelPicker);
  const terminal = scripted(idle);
  terminal.onInput = (input) => {
    if (input === "\r") {
      terminal.text = expanded.replace("    ↓ 9 more", "");
      setTimeout(() => {
        terminal.text = expanded;
      }, 200);
    }
    if (input === "\x1b[B") terminal.text = capture("short-first-extended");
    if (input === "s") terminal.text = idle;
  };
  const selected = setPickerModel(
    {
      terminal,
      submit: () => {
        terminal.text = capture("short-collapsed");
        return Promise.resolve();
      },
    },
    claudeModelPicker,
    "Fable 5.1",
    1_000,
  );
  await Promise.all([
    vi.advanceTimersByTimeAsync(1_000),
    expect(selected).resolves.toBeUndefined(),
  ]);
  expect(terminal.inputs).toEqual(["\r", "\x1b[B", "s"]);
});

const footerCut = capture("footer-cut-edge-arrow");
test("C-API-55 an unparsed effort row with a far-right down arrow allows only owned cleanup", () => {
  expect(claudeModelPicker.isOwnPickerWindow(footerCut, { opened: true })).toBe(true);
  expect(claudeModelPicker.isOwnPickerWindow(footerCut, { opened: false })).toBe(false);
  expect(claudeModelPicker.activeDialog(footerCut, { opened: true })).toBeUndefined();
});

test.each([
  ["one space before the arrow", footerCut.replace(/ +↓$/, " ↓")],
  ["a non-native control", footerCut.replace("High effort", "Host prompt")],
  ["a later human prompt", `${footerCut}\n❯ a human prompt`],
] as const)("C-API-55 footer-cut cleanup refuses %s", (_name, text) => {
  expect(claudeModelPicker.isOwnPickerWindow(text, { opened: true })).toBe(false);
});

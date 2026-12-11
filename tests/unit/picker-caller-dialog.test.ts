/**
 * A dialog the caller owns that replaces ours, Claude's `PreModelSwitch` hook confirmation,
 * is left for the caller: a failed operation's survivor is forgotten on it, even after our
 * own dialog was seen (PRD §5.3, C-API-55).
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { claudeModelPicker } from "../../src/claude/model-picker.ts";
import { setPickerModel } from "../../src/core/models/picker.ts";
import type { ModelDialogAuthority } from "../../src/core/models/rows.ts";
import { claudePickerViewport } from "../helpers/model-dialog-viewports.ts";
import {
  claudeHookSwitchConfirmation,
  claudeModelCacheConfirmation341,
  claudePickerCursorOnHaiku,
} from "../helpers/model-pickers.ts";
import { cleanupHarness, failure } from "../helpers/picker-harness.ts";
import { scripted } from "./scripted-terminal.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const opened: ModelDialogAuthority = { opened: true };
/**
 * The hook's confirmation cut mid-paint, before its reason is legible: until then it is the
 * shell a cache warning shares, so it is held on as ours and never answered.
 */
const paintingHookShell = "Switch model?\nA PreModelSw";

test("C-API-55 the hook confirmation is positive evidence, and its shell is not", () => {
  expect(claudeModelPicker.activeDialog(paintingHookShell, opened)).toBe("painting");
  expect(claudeModelPicker.requiresCallerDecision(paintingHookShell)).toBe(false);
  expect(claudeModelPicker.activeDialog(claudeHookSwitchConfirmation, opened)).toBeUndefined();
  expect(claudeModelPicker.requiresCallerDecision(claudeHookSwitchConfirmation)).toBe(true);
});

test.each([
  ["its complete picker", claudePickerViewport],
  ["the hook's painting shell", paintingHookShell],
])("C-API-55 a hook confirmation that replaced %s holds no input", async (_name, seen) => {
  const { screen, writes, picker } = cleanupHarness(claudeModelPicker);
  const failed = expect(
    picker.run("set_model", claudeModelPicker, 5000, async (io) => {
      await io.submit("/model", new AbortController().signal);
      screen.text = seen;
      io.terminal.snapshot();
      screen.text = claudeHookSwitchConfirmation;
      throw failure;
    }),
  ).rejects.toBe(failure);
  await vi.advanceTimersByTimeAsync(1100);
  await failed;
  expect(writes).toEqual(["/model"]);
  expect(picker.blocksInput()).toBe(false);
});

/** Cleanup's bound ends while the shell still paints, so the shell is kept as ours. */
test.each([
  ["hook confirmation", paintingHookShell, claudeHookSwitchConfirmation],
  [
    "warning with missing cost copy",
    "Switch model?\nYour next res",
    claudeModelCacheConfirmation341.replace("will be slower", "may differ"),
  ],
])("C-API-55 a failed picker hands the %s to the caller", async (_, shell, complete) => {
  const { screen, writes, picker } = cleanupHarness(claudeModelPicker);
  const failed = expect(
    picker.run("set_model", claudeModelPicker, 5000, async (io) => {
      await io.submit("/model", new AbortController().signal);
      screen.text = shell;
      io.terminal.snapshot();
      throw failure;
    }),
  ).rejects.toBe(failure);
  await vi.advanceTimersByTimeAsync(1100);
  await failed;
  expect(picker.blocksInput()).toBe(true);
  screen.text = complete;
  expect(claudeModelPicker.requiresCallerDecision(screen.text)).toBe(true);
  expect(picker.blocksInput()).toBe(false);
  expect(writes).toEqual(["/model"]);
});

test("C-API-24 a late hook confirmation blocks screen-only success until the caller answers", async () => {
  const terminal = scripted(claudePickerCursorOnHaiku);
  terminal.onInput = () => {
    terminal.text = "❯ ";
    setTimeout(() => {
      terminal.text = claudeHookSwitchConfirmation;
    }, 20);
  };
  const accepted = vi.fn();
  const operation = setPickerModel(
    { terminal, submit: async () => {} },
    claudeModelPicker,
    "haiku",
    1500,
  ).then(accepted);
  await vi.advanceTimersByTimeAsync(500);
  expect(accepted).not.toHaveBeenCalled();
  expect(terminal.inputs).toEqual(["s"]);
  terminal.text = "❯ ";
  await vi.advanceTimersByTimeAsync(500);
  await operation;
  expect(accepted).toHaveBeenCalledOnce();
});

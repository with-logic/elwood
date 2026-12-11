/** Owned picker failures warn once and send only vouched cleanup keys (C-ATTN-15). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { claudeModelPicker } from "../../src/claude/model-picker.ts";
import { codexModelPicker } from "../../src/codex/model-picker.ts";
import { elwoodError } from "../../src/core/errors.ts";
import type { ModelPickerSpec } from "../../src/core/models/picker.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { claudeHookSwitchConfirmation } from "../helpers/model-pickers.ts";
import {
  closedComposer,
  escapeKey,
  failure,
  guardedPickerHarness,
} from "../helpers/picker-harness.ts";

const claude = capturedFrame("claude-2.1.341/model-picker/tall-opening");
const codex = capturedFrame("codex-0.172.0/model-picker/unscrolled-wrapped-80-cols");
const changedHint = claude.replace("↑/↓ to navigate", "↑/↓ to move");
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const timedOut = elwoodError(
  "model_automation_failed",
  "Timed out waiting for model picker operation.",
);

async function failOnUnknownPicker(spec: ModelPickerSpec, frame: string) {
  const warn = vi.fn();
  const { writes, failWith, picker } = guardedPickerHarness(
    closedComposer(spec),
    (key, screen) => {
      if (key === escapeKey) screen.text = closedComposer(spec);
    },
    spec,
    {},
    warn,
  );
  const failed = failWith(frame, timedOut).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(2_000);
  return { warn, writes, picker, error: await failed };
}

test("C-ATTN-15 a changed Claude navigation hint warns once and allows one cleanup Escape", async () => {
  expect(claudeModelPicker.activeDialog(changedHint, { opened: true })).toBeUndefined();
  expect(claudeModelPicker.isOwnPickerWindow(changedHint, { opened: false })).toBe(false);
  const { warn, writes, picker, error } = await failOnUnknownPicker(claudeModelPicker, changedHint);
  expect(warn).toHaveBeenCalledExactlyOnceWith();
  expect(writes).toEqual(["/model", escapeKey]);
  expect(picker.blocksInput()).toBe(false);
  expect(error).toMatchObject({
    message: expect.stringContaining("open in a layout Elwood could not parse"),
  });
});

test.each([
  [
    "Claude hint with changed Escape binding",
    claudeModelPicker,
    changedHint.replace("esc to cancel", "esc to accept"),
  ],
  [
    "Claude hint without a model action",
    claudeModelPicker,
    changedHint.replace("s to use this session only · ", ""),
  ],
  ["Claude unknown overlay", claudeModelPicker, `${changedHint}\n❯ personal draft`],
  [
    "Codex unknown key hints",
    codexModelPicker,
    codex.replace("enter select · esc back", "private new footer"),
  ],
] as const)("C-ATTN-15 %s warns once and keeps input held", async (_name, spec, frame) => {
  expect(spec.activeDialog(frame, { opened: true })).toBeUndefined();
  expect(spec.isOwnPickerWindow(frame, { opened: false })).toBe(false);
  const { warn, writes, picker, error } = await failOnUnknownPicker(spec, frame);
  expect(warn).toHaveBeenCalledExactlyOnceWith();
  expect(writes).toEqual(["/model"]);
  expect(picker.blocksInput()).toBe(true);
  expect(error).toBe(timedOut);
});

test("C-ATTN-15 a caller-owned confirmation below the old picker title has no picker warning", async () => {
  const warn = vi.fn();
  const { failWith, writes } = guardedPickerHarness(
    closedComposer(claudeModelPicker),
    undefined,
    claudeModelPicker,
    {},
    warn,
  );
  const failed = expect(failWith(`Select model\n${claudeHookSwitchConfirmation}`)).rejects.toBe(
    failure,
  );
  await vi.advanceTimersByTimeAsync(2_000);
  await failed;
  expect(writes).toEqual(["/model"]);
  expect(warn).not.toHaveBeenCalled();
});

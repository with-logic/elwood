/** Owned picker failures warn once and send only vouched cleanup keys (C-ATTN-15). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { claudeModelPicker } from "../../src/claude/model-picker.ts";
import { codexModelPicker } from "../../src/codex/model-picker.ts";
import { elwoodError } from "../../src/core/errors.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { claudeHookSwitchConfirmation } from "../helpers/model-pickers.ts";
import { closedComposer, escapeKey, guardedPickerHarness } from "../helpers/picker-harness.ts";

const claude = capturedFrame("claude-2.1.341/model-picker/tall-opening");
const codex = capturedFrame("codex-0.172.0/model-picker/unscrolled-wrapped-80-cols");
const changedHint = claude.replace("↑/↓ to navigate", "↑/↓ to move");
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test.each([
  ["Claude navigation hint changed", claudeModelPicker, changedHint, true],
  [
    "Claude hint with changed Escape binding",
    claudeModelPicker,
    changedHint.replace("esc to cancel", "esc to accept"),
    false,
  ],
  [
    "Claude hint without a model action",
    claudeModelPicker,
    changedHint.replace("s to use this session only · ", ""),
    false,
  ],
  ["Claude unknown overlay", claudeModelPicker, `${changedHint}\n❯ personal draft`, false],
  [
    "Codex unknown key hints",
    codexModelPicker,
    codex.replace("enter select · esc back", "private new footer"),
    false,
  ],
] as const)("C-ATTN-15 %s warns once, and only a vouched window gets Escape", async (_name, spec, frame, sendsEscape) => {
  expect(spec.activeDialog(frame, { opened: true })).toBeUndefined();
  expect(spec.isOwnPickerWindow(frame, { opened: false })).toBe(false);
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
  const timedOut = elwoodError(
    "model_automation_failed",
    "Timed out waiting for model picker operation.",
  );
  const failed = failWith(frame, timedOut).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(warn).toHaveBeenCalledExactlyOnceWith();
  expect(writes).toEqual(sendsEscape ? ["/model", escapeKey] : ["/model"]);
  expect(picker.blocksInput()).toBe(!sendsEscape);
  if (sendsEscape)
    expect(await failed).toMatchObject({
      message: expect.stringContaining("open in a layout Elwood could not parse"),
    });
  else expect(await failed).toBe(timedOut);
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
  const failed = expect(
    failWith(`Select model\n${claudeHookSwitchConfirmation}`),
  ).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(2_000);
  await failed;
  expect(writes).toEqual(["/model"]);
  expect(warn).not.toHaveBeenCalled();
});

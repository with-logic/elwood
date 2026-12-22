/** A canceled or unsafe native observation cannot dispatch a recovery key (C-API-56/73). */
import { expect, test, vi } from "vitest";
import type { PreparedPaste } from "../../src/core/input/paste-guard.ts";
import {
  prepareDraftRetries,
  prepareUncheckedDraftRecovery,
} from "../../src/core/input/unchecked-draft-recovery.ts";

test("C-API-73 refuses recovery without a raw-input owner or through an unsafe frame", async () => {
  const write = vi.fn();
  const terminal = { sendInput: write, renderFailed: true };
  const isOwned = vi.fn(() => true);
  const guard = {
    prepareStaged: () => isOwned,
    prepareUncheckedDraft: () => ({ marker: undefined, matches: isOwned }),
  };
  const noEvidence = prepareUncheckedDraftRecovery(
    terminal,
    guard,
    "unchecked_prompt",
    "draft",
    {},
    undefined,
  );
  expect(noEvidence).toBeUndefined();
  const plan = prepareUncheckedDraftRecovery(
    terminal,
    guard,
    "unchecked_prompt",
    "draft",
    {},
    { revoked: () => false },
  )!;
  expect(plan.bind(undefined)).toBeUndefined();
  const recovery = plan.bind(new AbortController().signal)!;
  await recovery(new AbortController().signal, () => true);
  expect(write).not.toHaveBeenCalled();
  expect(isOwned).not.toHaveBeenCalled();
  terminal.renderFailed = false;
  await recovery(new AbortController().signal, () => true);
  expect(write).toHaveBeenCalledExactlyOnceWith("\r");
});

test("C-API-73 avoids waiting for paint once native evidence revokes recovery", async () => {
  const write = vi.fn();
  const settled = vi.fn(async () => undefined);
  const matches = vi.fn(() => true);
  const recovery = prepareUncheckedDraftRecovery(
    { sendInput: write, settled },
    { prepareUncheckedDraft: () => ({ marker: undefined, matches }) },
    "unchecked_prompt",
    "draft",
    {},
    { revoked: () => true },
  )!.bind(new AbortController().signal)!;
  await recovery(new AbortController().signal, () => true);
  expect(settled).not.toHaveBeenCalled();
  expect(matches).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

test.each([
  true,
  false,
])("C-API-73 a rejected recovery key reports at most one warning (observer: %s)", async (observes) => {
  const sendInput = vi.fn().mockRejectedValue(new Error("private native detail"));
  const onRecoveryFailure = vi.fn(() => {
    throw new Error("listener failure");
  });
  const guard = {
    prepareUncheckedDraft: () => ({ marker: undefined, matches: () => true }),
    ...(observes ? { onRecoveryFailure } : {}),
  };
  const plan = prepareUncheckedDraftRecovery(
    { sendInput },
    guard,
    "unchecked_prompt",
    "draft",
    {},
    { revoked: () => false },
  )!;
  const attempt = plan.bind(new AbortController().signal)!;
  const signal = new AbortController().signal;
  await attempt(signal, () => true);
  await attempt(signal, () => true);
  expect(sendInput).toHaveBeenCalledExactlyOnceWith("\r");
  expect(onRecoveryFailure.mock.calls).toEqual(observes ? [[]] : []);
});

test("C-API-73 a failed queue retry can retire without a warning observer", async () => {
  const sendInput = vi.fn().mockRejectedValue(new Error("fixture write failed"));
  const prepared: PreparedPaste = {
    queue: {
      stillVisible: () => true,
      cleared: () => false,
      matchesIdleDraft: () => false,
      submissionKey: () => "\t",
      watchNativePending: vi.fn(),
      observeCallerDraft: vi.fn(),
      matchesEditedPrompt: () => false,
      recovery: {
        key: () => "\t",
        revoked: () => false,
        retainedKey: () => undefined,
        retainedRevoked: () => false,
        setRetainedWakeup: vi.fn(),
      },
    },
  };
  const signal = new AbortController().signal;
  prepareDraftRetries(
    { sendInput },
    undefined,
    "unchecked_prompt",
    prepared,
    "draft",
    {},
    undefined,
  )(signal, true);
  await prepared.queuedRetry!.attempt(signal, () => true);
  expect(sendInput).toHaveBeenCalledExactlyOnceWith("\t");
});

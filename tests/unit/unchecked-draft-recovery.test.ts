/** A canceled or unsafe native observation cannot dispatch a recovery key (C-API-56/73). */
import { expect, test, vi } from "vitest";
import { prepareUncheckedDraftRecovery } from "../../src/core/input/unchecked-draft-recovery.ts";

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

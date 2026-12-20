/** A canceled or unsafe native observation cannot dispatch a recovery key (C-API-56/73). */
import { expect, test, vi } from "vitest";
import { prepareUncheckedDraftRecovery } from "../../src/core/input/unchecked-draft-recovery.ts";

test("C-API-73 refuses recovery without a raw-input owner or through an unsafe frame", async () => {
  const write = vi.fn();
  const terminal = { sendInput: write, renderFailed: true };
  const isOwned = vi.fn(() => true);
  const guard = { prepareStaged: () => isOwned, prepareUncheckedDraft: () => isOwned };
  const bind = prepareUncheckedDraftRecovery(
    terminal,
    guard,
    "unchecked_prompt",
    "draft",
    {},
    undefined,
  )!;
  expect(bind(undefined)).toBeUndefined();
  const recovery = bind(new AbortController().signal)!;
  await recovery(new AbortController().signal, () => true);
  expect(write).not.toHaveBeenCalled();
  expect(isOwned).not.toHaveBeenCalled();
  terminal.renderFailed = false;
  await recovery(new AbortController().signal, () => true);
  expect(write).toHaveBeenCalledExactlyOnceWith("\r");
});

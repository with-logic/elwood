/** Propagate the caller's paste purpose through Enter recovery (PRD §5.7, C-API-31/77). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ControlQueue } from "../../src/core/control-queue/index.ts";
import {
  pasteNudgeDelayMs,
  pasteSettleDelayMs,
  queuedInputSubmitter,
} from "../../src/core/input/index.ts";
import type { PasteConfirmation } from "../../src/core/input/paste-guard.ts";
import { watched } from "./backstop-input-harness.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test.each([
  ["prompt", false, 1],
  ["guidance", true, 2],
] as const)("C-API-31 %s passes its purpose to the recovery check for its physical Enter", async (kind, guidance, expectedEnters) => {
  let started = false;
  const recoveryCheck = { revoked: () => false };
  const confirmation = {
    captureRecovery: vi.fn<PasteConfirmation["captureRecovery"]>((check, guide) => ({
      revoked: () => check.revoked() || (!guide && started),
    })),
    observePaste: vi.fn<PasteConfirmation["observePaste"]>((forward) => forward),
  };
  const { guard } = watched(
    { staged: () => true, captureRecovery: () => recoveryCheck },
    false,
    confirmation,
  );
  const sendInput = vi.fn();
  const queue = new ControlQueue(
    queuedInputSubmitter({ sendInput }, guard),
    () => new Error("closed"),
    () => {},
  );
  queue.markReady();
  try {
    const sent = queue.send("draft", kind);
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
    await sent;
    expect(sendInput.mock.calls).toEqual([["\x1b[200~draft\x1b[201~"], ["\r"]]);
    started = true;
    await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs);
    expect(sendInput.mock.calls.filter(([data]) => data === "\r")).toHaveLength(expectedEnters);
    expect(confirmation.captureRecovery).toHaveBeenCalledExactlyOnceWith(
      recoveryCheck,
      guidance,
      {},
    );
    expect(confirmation.observePaste).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      "draft",
      guidance,
      {},
    );
  } finally {
    queue.close();
  }
});

test("C-API-77 the startup backstop keeps its own confirmation deadline", async () => {
  const confirmation = {
    captureRecovery: vi.fn<PasteConfirmation["captureRecovery"]>((check) => check),
    observePaste: vi.fn<PasteConfirmation["observePaste"]>((forward) => forward),
  };
  const { send, emitWarnings } = watched({}, true, confirmation);
  await send();
  vi.advanceTimersByTime(5_000);
  expect(confirmation.observePaste).not.toHaveBeenCalled();
  expect(emitWarnings).not.toHaveBeenCalled();
  vi.advanceTimersByTime(25_000);
  expect(emitWarnings.mock.calls[0]?.[0][0]?.code).toBe("backstop_input_unconfirmed");
});

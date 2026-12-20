/** Propagate the caller's paste purpose through Enter recovery (PRD §5.7, C-API-31). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ControlQueue } from "../../src/core/control-queue/index.ts";
import {
  pasteNudgeDelayMs,
  pasteSettleDelayMs,
  queuedInputSubmitter,
} from "../../src/core/input/index.ts";
import type { PasteConfirmation } from "../../src/core/input/paste-guard.ts";
import { watchSessionPastes } from "../../src/runtime/session/paste-confirmation.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test.each([
  ["prompt", "pasted_input", 1],
  ["guidance", "guidance", 2],
  ["unchecked_prompt", "unchecked_prompt", 1],
] as const)("C-API-31 %s passes its purpose to the recovery check for its physical Enter", async (kind, mode, expectedEnters) => {
  let started = false;
  const recoveryCheck = { revoked: () => false };
  const confirmation = {
    captureRecovery: vi.fn<PasteConfirmation["captureRecovery"]>((check, purpose) => ({
      revoked: () => check.revoked() || (purpose !== "guidance" && started),
    })),
    observePaste: vi.fn<PasteConfirmation["observePaste"]>((forward) => forward),
  };
  const guard = watchSessionPastes(
    { snapshot: () => "draft", staged: () => true, captureRecovery: () => recoveryCheck },
    () => confirmation,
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
    const unchecked = kind === "unchecked_prompt";
    expect(confirmation.captureRecovery).toHaveBeenCalledExactlyOnceWith(recoveryCheck, mode);
    expect(confirmation.observePaste).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      "draft",
      mode === "guidance",
      unchecked ? { hasInputTargetOverride: true } : {},
    );
  } finally {
    queue.close();
  }
});

test.each([
  { frame: "unfamiliar", empty: undefined, expectedEnters: 1 },
  { frame: "verified", empty: {}, expectedEnters: 2 },
])("C-API-78 force keeps recovery tied to a verified $frame composer", async ({
  empty,
  expectedEnters,
}) => {
  const sendInput = vi.fn();
  const queue = new ControlQueue(
    queuedInputSubmitter(
      { sendInput },
      { emptyFrame: () => empty, prepareStaged: () => () => true },
    ),
    () => new Error("closed"),
    () => {},
  );
  queue.markReady();
  try {
    const sent = queue.send("draft", "forced_prompt");
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
    await sent;
    expect(sendInput.mock.calls).toEqual([["\x1b[200~draft\x1b[201~"], ["\r"]]);
    await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs);
    expect(sendInput.mock.calls.filter(([data]) => data === "\r")).toHaveLength(expectedEnters);
  } finally {
    queue.close();
  }
});

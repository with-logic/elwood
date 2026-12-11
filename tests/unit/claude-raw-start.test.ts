/** Verify deferred raw ownership without involving bridge or PTY time (C-HOOK-11). */
import { afterEach, expect, test, vi } from "vitest";
import { unheardInputLimitMs } from "../../src/claude/session/guidance/ledger.ts";
import { ClaudeRawStarts, isRawEnter } from "../../src/claude/session/raw-start.ts";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";

afterEach(() => vi.useRealTimers());

test.each([
  ["raw\r\n", true],
  [new Uint8Array([13, 10]), true],
  [new Uint8Array([10]), false],
  [new Uint8Array([120]), false],
] as const)("raw Enter recognition for %j", (input, expected) => {
  expect(isRawEnter(input)).toBe(expected);
});

test("a replacement rejects a late handler reply and withdrawn expiry", async () => {
  vi.useFakeTimers();
  const ledger = new SubmissionLedger();
  const starts = new ClaudeRawStarts(ledger, () => undefined);
  const expired = vi.fn();
  starts.reserve(expired);
  const first = starts.captureSubmit()!;
  expect(starts.captureSubmit()).toBeUndefined();
  starts.reserve(expired);
  const later = ledger.pendingRawStart;
  expect(later).not.toBe(first);
  expect(starts.settle(first, "cancelled")).toBe("stale");
  expect(ledger.pendingRawStart).toBe(later);
  await ledger.forwardEnter(() => undefined);
  await vi.advanceTimersByTimeAsync(unheardInputLimitMs + 10);
  expect(expired).not.toHaveBeenCalled();
});

test("an outstanding anonymous predecessor cannot resolve the raw successor", () => {
  const ledger = new SubmissionLedger();
  const starts = new ClaudeRawStarts(ledger, () => undefined);
  starts.open(undefined);
  starts.reserve(() => undefined);
  const pending = starts.captureSubmit()!;
  expect(starts.settle(pending, "accepted", "successor")).toBe("accepted");
  expect(starts.ambiguousEnd(undefined)).toBe(true);
  expect(starts.ambiguousEnd("successor")).toBe(true);
});

test("a non-submit command acknowledgement cannot cancel an authenticated callback", () => {
  vi.useFakeTimers();
  const ledger = new SubmissionLedger();
  const starts = new ClaudeRawStarts(ledger, () => undefined);
  const expired = vi.fn();
  starts.reserve(expired);
  const pending = starts.captureSubmit();
  expect(pending).toBeDefined();
  starts.cancelUnheard();
  expect(ledger.pendingRawStart).toBe(pending);
  starts.close();
  starts.cancelUnheard();
  expect(expired).not.toHaveBeenCalled();
});

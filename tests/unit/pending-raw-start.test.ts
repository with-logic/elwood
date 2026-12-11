/** Pending raw starts stay distinct from committed and in-flight PTY writes (C-HOOK-11/15). */
import { expect, test } from "vitest";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";

test("a stale raw resolution cannot settle the newer reservation", () => {
  const ledger = new SubmissionLedger();
  const old = ledger.reserveRawStart();
  const latest = ledger.reserveRawStart();
  expect(ledger.pendingEnter).toBeUndefined();
  expect(ledger.current).toBeUndefined();
  expect(ledger.settleRawStart(old, "cancelled")).toBe(false);
  expect(ledger.pendingRawStart).toBe(latest);
  expect(ledger.settleRawStart(latest, "accepted")).toBe(true);
  expect(ledger.current).toBe(latest.identity);
  expect(ledger.pendingRawStart).toBeUndefined();
  expect(ledger.settleRawStart(latest, "cancelled")).toBe(false);
});

test("a successful queued Enter supersedes a raw reservation while a failed one does not", async () => {
  const ledger = new SubmissionLedger();
  const raw = ledger.reserveRawStart();
  await expect(ledger.forwardEnter(() => Promise.reject(new Error("PTY failed")))).rejects.toThrow(
    "PTY failed",
  );
  expect(ledger.pendingRawStart).toBe(raw);
  await ledger.forwardEnter(() => undefined);
  expect(ledger.pendingRawStart).toBeUndefined();
  expect(ledger.current).not.toBe(raw.identity);
  expect(ledger.settleRawStart(raw, "accepted")).toBe(false);
});

test("a raw start can supersede an older Enter awaiting its transport reply", async () => {
  const ledger = new SubmissionLedger();
  const forwarded = Promise.withResolvers<void>();
  const physical = ledger.forwardEnter(() => forwarded.promise);
  const entered = ledger.pendingEnter;
  const raw = ledger.reserveRawStart();
  expect(raw.predecessor).toBe(entered);
  expect(ledger.settleRawStart(raw, "accepted")).toBe(true);
  expect(ledger.owns(raw.identity)).toBe(true);
  forwarded.resolve();
  await physical;
  expect(ledger.pendingEnter).toBeUndefined();
  expect(ledger.current).toBe(raw.identity);
});

test("an unaccepted physical predecessor cannot lend its reservation to raw acceptance", async () => {
  const ledger = new SubmissionLedger();
  const forwarded = Promise.withResolvers<void>();
  const physical = ledger.forwardEnter(() => forwarded.promise);
  const raw = ledger.reserveRawStart();
  forwarded.reject(new Error("PTY failed"));
  await expect(physical).rejects.toThrow("PTY failed");
  expect(ledger.settleRawStart(raw, "accepted")).toBe(false);
  expect(ledger.pendingRawStart).toBeUndefined();
  expect(ledger.current).toBeUndefined();
});

test("a raw Enter after the queued write began remains reserved when that write commits", async () => {
  const ledger = new SubmissionLedger();
  const forwarded = Promise.withResolvers<void>();
  const physical = ledger.forwardEnter(() => forwarded.promise);
  const raw = ledger.reserveRawStart();
  forwarded.resolve();
  await physical;
  expect(ledger.pendingRawStart).toBe(raw);
  expect(ledger.current).toBe(raw.predecessor);
  expect(ledger.settleRawStart(raw, "cancelled")).toBe(true);
  expect(ledger.current).toBe(raw.predecessor);
});

test("an independently verified native start can supersede raw input", () => {
  const ledger = new SubmissionLedger();
  const raw = ledger.reserveRawStart();
  const native = ledger.admitNativeStart(raw.predecessor);
  expect(native).toBe(ledger.current);
  expect(ledger.pendingRawStart).toBeUndefined();
  expect(ledger.settleRawStart(raw, "accepted")).toBe(false);
});

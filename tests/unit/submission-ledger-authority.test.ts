/** The physical submission ledger checks authority before any Enter (C-API-56). */
import { expect, test, vi } from "vitest";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";

test("C-API-56 ledger verifies each Enter before forwarding it or reserving an identity", async () => {
  const ledger = new SubmissionLedger();
  await ledger.forwardEnter(() => undefined);
  const current = ledger.current;
  const dispatch = vi.fn();
  const verify = vi.fn(() => {
    expect(ledger.pendingEnter).toBeUndefined();
    throw new Error("draft changed");
  });
  await expect(ledger.forwardEnter(dispatch, { newIdentity: true, verify })).rejects.toThrow(
    "draft changed",
  );
  expect(dispatch).not.toHaveBeenCalled();
  expect(ledger.current).toBe(current);
  await ledger.forwardEnter(dispatch, { newIdentity: false });
  expect(dispatch).toHaveBeenCalledOnce();
  expect(ledger.current).toBe(current);
});

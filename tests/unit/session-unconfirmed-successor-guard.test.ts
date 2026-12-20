/** The fallback may trust an empty composer, never an unrelated draft (C-API-73). */
import { expect, test, vi } from "vitest";
import type { QueuedOperation } from "../../src/core/control-queue/types.ts";
import {
  composerClearanceTimeoutMs,
  guardUnconfirmedSuccessor,
  needsFreshComposer,
} from "../../src/runtime/session/previous-draft-write-guard.ts";

test("C-API-73 forced, image, awaited and command sends keep fresh-clearance requirements", () => {
  const plain: QueuedOperation = {
    kind: "unchecked_prompt",
    input: "sample",
    origin: { kind: "caller" },
    mayBypassReadiness: false,
    resolve: () => undefined,
    reject: () => undefined,
  };
  const attach = async () => undefined;
  expect(needsFreshComposer(plain)).toBe(false);
  expect(needsFreshComposer({ ...plain, origin: { kind: "loop", loopId: "batch" } })).toBe(false);
  expect(needsFreshComposer({ ...plain, kind: "forced_prompt" })).toBe(true);
  expect(needsFreshComposer({ ...plain, kind: "login" })).toBe(true);
  expect(needsFreshComposer({ ...plain, attach })).toBe(true);
  expect(
    needsFreshComposer({ ...plain, origin: { kind: "caller", awaitInputConsumption: true } }),
  ).toBe(true);
});

test("C-API-73 each write checks the composer and an unrelated draft cancels recovery", () => {
  vi.useFakeTimers();
  try {
    let state: "empty" | "ours" | "other" = "empty";
    const existing = vi.fn().mockReturnValue(true);
    const guard = guardUnconfirmedSuccessor(
      () => state === "empty",
      { isStaged: () => state === "ours", observePaste: () => undefined },
      existing,
    );
    expect(guard("paste")).toBe(true);
    state = "other";
    expect(guard("enter")).toBe(false);
    expect(guard("recovery")).toBe(false);
    vi.advanceTimersByTime(composerClearanceTimeoutMs - 1);
    expect(guard("enter")).toBe(false);
    vi.advanceTimersByTime(1);
    expect(() => guard("enter")).toThrow(
      "Elwood could not verify the pasted message before Enter. Check the composer before retrying.",
    );
    expect(() => guard("paste")).toThrow(
      "The previous message draft did not clear. Check the composer. If a draft remains, submit or clear it before retrying.",
    );
    state = "ours";
    expect(guard("enter")).toBe(true);
    existing.mockReturnValue(false);
    expect(guard("enter")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

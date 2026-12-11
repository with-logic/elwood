/** Submission fences at the root start and Stop boundaries (C-CODEX-31). */
import { expect, test } from "vitest";
import { registerCodexTurnReaders } from "../../src/codex/accepted-turn.ts";
import { CodexInputConfirmation } from "../../src/codex/session/input-confirmation.ts";
import { CodexNativeTurns } from "../../src/codex/session/native-turns.ts";
import {
  type SubmissionIdentity,
  SubmissionLedger,
} from "../../src/runtime/session/submission-ledger.ts";

test("a failed physical successor leaves the previous Stop owner current", async () => {
  const ledger = new SubmissionLedger();
  const turns = new CodexNativeTurns(ledger);
  expect(turns.started("first", undefined)).toBe(true);
  const first = ledger.current;
  const acceptsStop = turns.captureStop("first");
  expect(acceptsStop()).toBe(true);

  await expect(
    ledger.forwardEnter(() => {
      turns.submitted("successor", ledger.pendingEnter);
      expect(acceptsStop()).toBe(false);
      throw new Error("Enter could not be forwarded");
    }),
  ).rejects.toThrow("Enter could not be forwarded");
  expect(ledger.current).toBe(first);
  expect(acceptsStop()).toBe(true);
  expect(turns.captureStop("successor")()).toBe(false);
});

test("a verified autonomous successor invalidates an already captured Stop", () => {
  const ledger = new SubmissionLedger();
  const turns = new CodexNativeTurns(ledger);
  expect(turns.started("first", undefined)).toBe(true);
  const acceptsStop = turns.captureStop("first");
  expect(acceptsStop()).toBe(true);
  expect(turns.started("successor", undefined)).toBe(true);
  expect(acceptsStop()).toBe(false);
  expect(turns.captureStop("successor")()).toBe(true);
});

test("a verified start cannot overtake a hook waiting for its own rollout boundary", () => {
  const ledger = new SubmissionLedger();
  const turns = new CodexNativeTurns(ledger);
  turns.submitted("second", undefined);
  const second = ledger.current;
  expect(turns.started("first", undefined)).toBe(false);
  expect(ledger.current).toBe(second);
  expect(turns.started("second", undefined)).toBe(true);
});

test("a verified start can adopt the hook alias reserved during its Enter", async () => {
  const ledger = new SubmissionLedger();
  const turns = new CodexNativeTurns(ledger);
  let owner: SubmissionIdentity | undefined;
  await ledger.forwardEnter(() => {
    owner = ledger.pendingEnter;
    expect(ledger.admitNativeStart(undefined)).toBeUndefined();
    turns.submitted("entered", owner);
  });
  expect(ledger.admitNativeStart(undefined)).toBeUndefined();
  expect(turns.started("entered", undefined)).toBe(true);
  expect(ledger.current).toBe(owner);
  expect(turns.captureStop("entered")()).toBe(true);
});

test("an end waiting behind a hold runs its finalizer once and keeps the end for release", () => {
  const turns = new CodexNativeTurns(new SubmissionLedger());
  const applied: string[] = [];
  let finalizations = 0;
  turns.started("first", undefined);
  turns.observeEnd({ phase: "end", type: "task_complete", turnId: "first" }, () => finalizations++);
  turns.settleEnd(
    () => true,
    () => true,
    (cause) => applied.push(cause),
  );
  expect(finalizations).toBe(1);
  expect(applied).toEqual([]);
  turns.settleEnd(
    () => true,
    () => false,
    (cause) => applied.push(cause),
  );
  expect(finalizations).toBe(1);
  expect(applied).toEqual(["task_complete"]);
});

test("the root history retires old aliases without retaining an unbounded conversation", () => {
  const turns = new CodexNativeTurns(new SubmissionLedger());
  for (let step = 0; step <= 66; step++)
    expect(turns.started(`root-${step}`, undefined)).toBe(true);
  expect(turns.acceptsId("root-0")).toBe(true);
  expect(turns.acceptsId("root-65")).toBe(false);
  expect(turns.captureStop("root-0")()).toBe(false);
});

test("a synchronous submit echo resolves to the reserved physical Enter", async () => {
  const ledger = new SubmissionLedger();
  const session = {
    elwoodSessionId: "s",
    closing: new AbortController(),
    emitWarnings: () => {},
    submissionLedger: ledger,
  };
  registerCodexTurnReaders(session);
  const monitor = new CodexInputConfirmation(session);
  const write = monitor.observePaste((_data, dispatch) => dispatch(), "entered", false);
  await write("\r", () =>
    ledger.forwardEnter(() => {
      const owner = ledger.pendingEnter;
      expect(owner).toBeDefined();
      expect(monitor.observeSubmit("native-id", "entered")).toBe(owner);
    }),
  );
});

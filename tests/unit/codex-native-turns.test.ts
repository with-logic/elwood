/** Submission fences at the root start and Stop boundaries (C-CODEX-31). */
import { afterEach, expect, test, vi } from "vitest";
import { registerCodexTurnReaders } from "../../src/codex/accepted-turn.ts";
import { CodexInputConfirmation } from "../../src/codex/session/input-confirmation.ts";
import { CodexNativeTurns } from "../../src/codex/session/native-turns.ts";
import type { CodexRolloutBoundary } from "../../src/codex/transcript/rollout-boundary.ts";
import { maxNativeTurnIdCodeUnits } from "../../src/runtime/session/prompt-submissions/history.ts";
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

test("C-API-33 a held end reports once after catch-up and applies once on release", () => {
  const turns = new CodexNativeTurns(new SubmissionLedger());
  const applied: Extract<CodexRolloutBoundary, { phase: "end" }>["type"][] = [];
  const recordHold = vi.fn();
  const finalize = vi.fn();
  const settle = ({ caughtUp, blocked }: { caughtUp: boolean; blocked: boolean }) =>
    turns.settleEnd({
      isCaughtUp: () => caughtUp,
      isInputBlocked: () => blocked,
      recordHold,
      apply: (cause) => applied.push(cause),
    });
  turns.started("first", undefined);
  turns.observeEnd({ phase: "end", type: "task_complete", turnId: "first" }, finalize);
  settle({ caughtUp: false, blocked: true });
  expect(finalize).not.toHaveBeenCalled();
  expect(recordHold).not.toHaveBeenCalled();
  settle({ caughtUp: true, blocked: true });
  expect(finalize).toHaveBeenCalledOnce();
  expect(recordHold).toHaveBeenCalledOnce();
  settle({ caughtUp: true, blocked: true });
  expect(applied).toEqual([]);
  settle({ caughtUp: true, blocked: false });
  settle({ caughtUp: true, blocked: false });
  expect(finalize).toHaveBeenCalledOnce();
  expect(recordHold).toHaveBeenCalledOnce();
  expect(applied).toEqual(["task_complete"]);
});

test("the root history retires old aliases without retaining an unbounded conversation", () => {
  const turns = new CodexNativeTurns(new SubmissionLedger());
  for (let step = 0; step <= 66; step++)
    expect(turns.started(`root-${step}`, undefined)).toBe(true);
  expect(turns.acceptsRootTurnId("root-0")).toBe(true);
  expect(turns.acceptsRootTurnId("root-65")).toBe(false);
  expect(turns.captureStop("root-0")()).toBe(false);
});

function monitorFixture() {
  const ledger = new SubmissionLedger();
  const session = {
    elwoodSessionId: "s",
    closing: new AbortController(),
    emitWarnings: vi.fn(),
    submissionLedger: ledger,
  };
  registerCodexTurnReaders(session);
  const monitor = new CodexInputConfirmation(session);
  const write = monitor.observePaste((_data, dispatch) => dispatch(), "entered", false);
  return { ledger, monitor, write, emitWarnings: session.emitWarnings };
}

test("a synchronous submit echo resolves to the reserved physical Enter", async () => {
  const { ledger, monitor, write } = monitorFixture();
  await write("\r", () =>
    ledger.forwardEnter(() => {
      const owner = ledger.pendingEnter;
      expect(owner).toBeDefined();
      expect(monitor.observeSubmit({ turnId: "native-id", prompt: "entered" })).toBe(owner);
    }),
  );
});

test.each([
  " \t",
  "x".repeat(maxNativeTurnIdCodeUnits + 1),
])("an invalid native root ID leaves the current owner intact", (turnId) => {
  const ledger = new SubmissionLedger();
  const turns = new CodexNativeTurns(ledger);
  expect(turns.started("current", undefined)).toBe(true);
  const current = ledger.current;
  expect(turns.acceptsRootTurnId(turnId)).toBe(false);
  expect(turns.started(turnId, undefined)).toBe(false);
  expect(turns.captureStop(turnId)()).toBe(false);
  expect(ledger.current).toBe(current);
});

afterEach(() => vi.useRealTimers());

async function workingBeforeEcho() {
  vi.useFakeTimers();
  const fixture = monitorFixture();
  await fixture.write("\r", () => fixture.ledger.forwardEnter(() => {}));
  fixture.monitor.observeWorking();
  return fixture;
}

test("a submit echo can still identify the Enter after anonymous working evidence", async () => {
  const { ledger, monitor } = await workingBeforeEcho();
  expect(monitor.identifyEnterFromStart("native-id")).toBe(ledger.current);
  expect(monitor.observeSubmit({ turnId: "native-id", prompt: "entered" })).toBe(ledger.current);
  expect(monitor.observeSubmit({ turnId: "next-root", prompt: "entered" })).toBeUndefined();
});

test("a verified binding retires the anonymous working evidence", async () => {
  const { monitor } = await workingBeforeEcho();
  monitor.observeVerifiedRootStart("native-id", true);
  expect(monitor.observeSubmit({ turnId: "next-root", prompt: "entered" })).toBeUndefined();
});

test("a turn ending retires the anonymous working evidence", async () => {
  const { monitor } = await workingBeforeEcho();
  monitor.turnEnded();
  expect(monitor.observeSubmit({ turnId: "next-root", prompt: "entered" })).toBeUndefined();
});

test("anonymous working evidence expires without a missing-Enter warning", async () => {
  const { monitor, emitWarnings } = await workingBeforeEcho();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(monitor.observeSubmit({ turnId: "next-root", prompt: "entered" })).toBeUndefined();
  expect(emitWarnings).not.toHaveBeenCalled();
});

test("a completed physical Enter without an alias does not own the next raw submit", async () => {
  const ledger = new SubmissionLedger();
  const turns = new CodexNativeTurns(ledger);
  await ledger.forwardEnter(() => {});
  const first = ledger.current;
  turns.markEnded();
  turns.submitted("raw-next", undefined);
  expect(ledger.current).not.toBe(first);
  expect(turns.captureStop("raw-next")()).toBe(true);
});

test("a submitted root stops accepting evidence as soon as it ends", () => {
  const turns = new CodexNativeTurns(new SubmissionLedger());
  turns.submitted("first", undefined);
  expect(turns.acceptsRootTurnId("first")).toBe(true);
  turns.markEnded();
  expect(turns.acceptsRootTurnId("first")).toBe(false);
});

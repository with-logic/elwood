/** Bound ordered rollout evidence without spending a successor's Enter (C-API-31). */
import { expect, test, vi } from "vitest";
import { CodexNativeTurns } from "../../src/codex/session/native-turns.ts";
import { CodexRolloutStarts, type StartSlot } from "../../src/codex/session/rollout-starts.ts";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";

const screen = (): StartSlot => ({ owner: () => undefined });

test("an authenticated start anchors the rollout after earlier Enters overflow", () => {
  const starts = new CodexRolloutStarts();
  for (let i = 0; i < 64; i++) starts.stage(screen());
  const anchor = { ...screen(), turnId: "known" };
  const pending = screen();
  starts.stage(anchor);
  starts.stage(pending);
  expect(starts.hasEarlierStart(pending)).toBe(true);
  expect(starts.match("unknown", true)).toBe("ambiguous");
  expect(starts.match("known", true)).toBe(anchor);
  expect(starts.match("known", true)).toBe("ambiguous");
  expect(starts.match("current", true)).toBe(pending);
});

test("forwarding failure withdraws only a still-unnamed Enter", () => {
  const starts = new CodexRolloutStarts();
  const failed = screen();
  const accepted = { ...screen(), turnId: "accepted" };
  starts.stage(failed);
  starts.stage(accepted);
  starts.withdraw(failed);
  starts.withdraw(failed);
  starts.withdraw(accepted);
  expect(starts.match("unrelated", true)).toBe("ambiguous");
  expect(starts.match("accepted", false)).toBe(accepted);
  expect(starts.match("external", true)).toBeUndefined();
});

test("the verified alias cache evicts the oldest observed aliases", () => {
  const starts = new CodexRolloutStarts();
  const confirm = vi.fn();
  for (let i = 0; i <= 64; i++) {
    starts.stage({ ...screen(), confirm });
    expect(starts.match(`root-${i}`, true)).toBeDefined();
  }
  expect(starts.physicalOwnerOf("root-0")).toBeUndefined();
  expect(starts.physicalOwnerOf("root-1")).toBe("ambiguous");
});

test("pre-Enter recovery is revoked when a native successor claims the composer", () => {
  const starts = new CodexRolloutStarts();
  const ledger = new SubmissionLedger();
  const recovery = starts.captureRecovery({ revoked: () => false }, false, ledger, {});
  expect(recovery.revoked()).toBe(false);
  expect(ledger.admitNativeStart(undefined)).toBeDefined();
  expect(recovery.revoked()).toBe(true);
});

test("a delayed rollout end preserves the finalizer only before a root is identified", async () => {
  const ledger = new SubmissionLedger();
  const turns = new CodexNativeTurns(ledger);
  const older = { phase: "end", type: "task_complete", turnId: "old" } as const;
  const finalize = vi.fn();
  expect(turns.observeEnd(older, finalize)).toBe(finalize);
  await ledger.forwardEnter(() => {
    turns.submitted("current", ledger.pendingEnter);
    expect(turns.observeEnd(older, finalize)).toBeUndefined();
  });
  expect(turns.observeEnd(older, finalize)).toBeUndefined();
  expect(finalize).not.toHaveBeenCalled();
});

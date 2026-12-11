/** Bound ordered rollout evidence without spending a successor's Enter (C-API-31). */
import { expect, test, vi } from "vitest";
import { CodexInputConfirmation } from "../../src/codex/session/input-confirmation.ts";
import { CodexNativeTurns } from "../../src/codex/session/native-turns.ts";
import { armPromptDeadline } from "../../src/codex/session/prompt-deadline.ts";
import { CodexRolloutStarts, type StartSlot } from "../../src/codex/session/rollout-starts.ts";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";

const screen = (): StartSlot => ({ owner: () => undefined });

test("an authenticated start anchors the rollout after earlier Enters overflow", () => {
  const starts = new CodexRolloutStarts();
  for (let i = 0; i < 64; i++) starts.stage(screen());
  const anchor = { ...screen(), turnId: "known" };
  const ledger = new SubmissionLedger();
  const owner = ledger.admitNativeStart(undefined);
  const pending = { ...screen(), owner: () => owner, normalizedPromptDigest: "digest" };
  starts.stage(anchor);
  starts.stage(pending);
  expect(starts.hasEarlierStart(pending)).toBe(true);
  expect(starts.matchEcho("unknown", "digest", [pending], undefined, ledger)).toBe("ambiguous");
  expect(starts.matchEcho("unknown", "", [pending], undefined, ledger)).toBe("ambiguous");
  expect(starts.match("unknown", true)).toBe("ambiguous");
  expect(starts.match("known", true)).toBe(anchor);
  expect(starts.match("known", true)).toBe("ambiguous");
  expect(starts.matchEcho("current", "digest", [pending], undefined, ledger)).toBe(pending);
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

test("a rewritten echo requires an unambiguous live Enter", () => {
  const starts = new CodexRolloutStarts();
  const ledger = new SubmissionLedger();
  expect(starts.matchEcho("unowned", "", [screen()], undefined, ledger)).toBeUndefined();
  const owner = ledger.admitNativeStart(undefined);
  const working = { owner: () => owner, priorTurnId: "predecessor" };
  starts.stage(screen());
  starts.match("observed", true);
  starts.stage(working);
  expect(starts.matchEcho("observed", "", [], working, ledger)).toBe("ambiguous");
  expect(starts.matchEcho("predecessor", "", [], working, ledger)).toBeUndefined();
  expect(starts.matchEcho("untracked", "", [screen()], undefined, ledger)).toBeUndefined();
  expect(starts.matchEcho("owning", "", [], working, ledger)).toBe(working);
});

test("a distinct earlier echo returns its old physical owner", async () => {
  const ledger = new SubmissionLedger();
  const monitor = new CodexInputConfirmation({
    elwoodSessionId: "session",
    submissionLedger: ledger,
    closing: new AbortController(),
    emitWarnings: vi.fn(),
  });
  const enter = (text: string) =>
    monitor.observePaste(
      (_data, write) => write(),
      text,
      false,
    )("\r", () => ledger.forwardEnter(() => {}));
  await enter("earlier");
  const earlier = ledger.current;
  await enter("successor");
  expect(monitor.observeSubmit("A", "earlier")).toBe(earlier);
  expect(monitor.observeSubmit("B", "successor")).toBe(ledger.current);
});

test("only the owning Enter can emit its unconfirmed warning", async () => {
  vi.useFakeTimers();
  try {
    const ledger = new SubmissionLedger();
    const emitWarnings = vi.fn();
    const session = { elwoodSessionId: "session", submissionLedger: ledger, emitWarnings };
    await ledger.forwardEnter(() => {});
    const predecessor = ledger.current!;
    armPromptDeadline(
      session,
      () => predecessor,
      () => true,
    );

    await vi.advanceTimersByTimeAsync(1_000);
    await ledger.forwardEnter(() => {});
    const successor = ledger.current!;
    armPromptDeadline(
      session,
      () => successor,
      () => true,
    );

    await vi.advanceTimersByTimeAsync(4_000);
    expect(emitWarnings).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(emitWarnings).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({ code: "prompt_start_unconfirmed" }),
    ]);
  } finally {
    vi.useRealTimers();
  }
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

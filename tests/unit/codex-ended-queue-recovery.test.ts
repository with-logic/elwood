/** A late verified rollout end still needs its caught-up owner and modal proof (C-API-73). */
import { expect, test, vi } from "vitest";
import { CodexNativeTurns } from "../../src/codex/session/native-turns.ts";
import { CodexRecoveryEvidence } from "../../src/codex/session/recovery-evidence.ts";
import type { PreparedPaste } from "../../src/core/input/paste-guard.ts";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";

test.each([
  "before rollout",
  "during finalization",
])("C-API-73 rendered readiness %s leaves authenticated completion to settle", (when) => {
  const verified = vi.fn();
  const turns = new CodexNativeTurns(new SubmissionLedger(), verified);
  expect(turns.started("original", undefined)).toBe(true);
  const markReady = () => turns.markEnded();
  if (when === "before rollout") markReady();
  turns.observeEnd({ phase: "end", type: "task_complete", turnId: "original" }, markReady, true);
  let caughtUp = false;
  let blocked = true;
  const checks = {
    isCaughtUp: () => caughtUp,
    isInputBlocked: () => blocked,
    recordHold: vi.fn(),
    apply: vi.fn(),
  };
  expect(verified).not.toHaveBeenCalled();
  turns.settleEnd(checks);
  expect(verified).not.toHaveBeenCalled();
  caughtUp = true;
  turns.settleEnd(checks);
  expect(checks.recordHold).toHaveBeenCalledOnce();
  expect(verified).not.toHaveBeenCalled();
  blocked = false;
  turns.settleEnd(checks);
  turns.settleEnd(checks);
  expect(verified).toHaveBeenCalledExactlyOnceWith("original");
  expect(checks.apply).not.toHaveBeenCalled();
});

test("C-API-73 a rendered working turn revokes an armed idle retry", () => {
  const recovery = new CodexRecoveryEvidence();
  let root: string | undefined = "original";
  const draft: PreparedPaste = {
    queuedRetry: { attempt: vi.fn(), attemptRetained: vi.fn(), reportFailure: vi.fn() },
    queue: {
      stillVisible: () => true,
      cleared: () => false,
      matchesIdleDraft: () => true,
      submissionKey: () => "\t",
      watchNativePending: () => ({
        revoked: () => false,
        revokesRetainedRetry: () => false,
        sawPanel: () => false,
        stop: vi.fn(),
      }),
      observeCallerDraft: vi.fn(),
      matchesEditedPrompt: () => false,
    },
  };
  recovery.trackQueue(draft, vi.fn(), () => root, "draft-digest");
  root = undefined;
  recovery.noteQueuedDraftOwnerEnded("original");
  expect(draft.queue?.recovery?.key()).toBe("\r");
  recovery.rejectQueuedRetry("original", () => "other-digest");
  expect(draft.queue?.recovery?.revoked()).toBe(true);
  expect(draft.queue?.recovery?.retainedRevoked()).toBe(false);
  expect(draft.queue?.recovery?.retainedKey()).toBe("\r");
  recovery.revokeIdleRecovery();
  expect(draft.queue?.recovery?.retainedKey()).toBeUndefined();
  draft.finishDraftTracking?.();
});

test("C-API-73 completion rechecks a rollout end replaced during approval finalization", () => {
  const verified = vi.fn();
  const turns = new CodexNativeTurns(new SubmissionLedger(), verified);
  expect(turns.started("original", undefined)).toBe(true);
  const end = { phase: "end", type: "task_complete", turnId: "original" } as const;
  turns.observeEnd(end, () => turns.observeEnd(end));
  const checks = {
    isCaughtUp: () => true,
    isInputBlocked: () => false,
    recordHold: vi.fn(),
    apply: vi.fn(),
  };
  turns.settleEnd(checks);
  expect(verified).not.toHaveBeenCalled();
  expect(checks.apply).not.toHaveBeenCalled();
  turns.settleEnd(checks);
  expect(verified).toHaveBeenCalledExactlyOnceWith("original");
  expect(checks.apply).toHaveBeenCalledExactlyOnceWith("task_complete");
});

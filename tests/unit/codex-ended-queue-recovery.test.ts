/** A late verified rollout end still needs its caught-up owner and modal proof (C-API-73). */
import { expect, test, vi } from "vitest";
import { CodexNativeTurns } from "../../src/codex/session/native-turns.ts";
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
  turns.observeEnd({ phase: "end", type: "task_complete", turnId: "original" }, markReady);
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

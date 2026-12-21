/** Guard recent Codex aliases and prior root IDs independently (C-CODEX-31). */
import { expect, test } from "vitest";
import { CodexNativeTurns } from "../../src/codex/session/native-turns.ts";
import { CodexRootHistory } from "../../src/codex/session/root-history.ts";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";

test("C-CODEX-31 a pending Enter without a root rejects Stop for an earlier submitted ID", async () => {
  const ledger = new SubmissionLedger();
  const turns = new CodexNativeTurns(ledger);
  turns.submitted("first", undefined);
  turns.disown("first");
  expect(ledger.current).toBeDefined();
  expect(turns.ambiguousPermissionOwner("first")).toBe(ledger.current);
  for (let i = 0; i < 65; i++) turns.disown(`other-${i}`);
  expect(turns.ambiguousPermissionOwner("first")).toBeUndefined();
  expect(turns.acceptsRootTurnId("first")).toBe(false);
  expect(turns.acceptsRootTurnId("other-0")).toBe(true);
  await ledger.forwardEnter(() => {
    expect(turns.captureStop("first")()).toBe(false);
    expect(turns.captureStop("fresh")()).toBe(true);
  });
});

test("C-CODEX-31 a new authenticated hook can own a native successor", () => {
  const turns = new CodexNativeTurns(new SubmissionLedger());
  turns.submitted("first", undefined);
  turns.submitted("second", undefined);
  expect(turns.captureStop("first")()).toBe(false);
  expect(turns.captureStop("second")()).toBe(true);
});

test("C-CODEX-31 rollout-only successors still displace a submitted root", () => {
  const turns = new CodexNativeTurns(new SubmissionLedger());
  turns.submitted("first", undefined);
  expect(turns.started("first", undefined)).toBe(true);
  for (let i = 0; i <= 65; i++) expect(turns.started(`rollout-${i}`, undefined)).toBe(true);
  expect(turns.acceptsRootTurnId("first")).toBe(false);
  expect(turns.acceptsRootTurnId("rollout-0")).toBe(true);
  expect(turns.acceptsRootTurnId("new")).toBe(true);
});

test("C-CODEX-31 a replacement retires an owned end even before the scan settles", () => {
  const turns = new CodexNativeTurns(new SubmissionLedger());
  turns.started("first", undefined);
  turns.observeEnd({ phase: "end", type: "turn_aborted", turnId: "first" });
  expect(turns.started("second", undefined)).toBe(true);
  for (let i = 0; i < 65; i++) turns.disown(`other-${i}`);
  expect(turns.acceptsRootTurnId("first")).toBe(false);
  expect(turns.captureStop("second")()).toBe(true);
});

test("C-CODEX-31 completed roots retain only the first 1,024 IDs beyond recent aliases", () => {
  const history = new CodexRootHistory();
  for (let i = 0; i < 1090; i++) history.retire(`root-${i}`, "launch");
  expect(history.accepts("root-1023")).toBe(false);
  expect(history.accepts("root-1024")).toBe(true);
  expect(history.accepts("root-1025")).toBe(true);
  expect(history.accepts("root-1026")).toBe(false);
  expect(history.accepts("root-1089")).toBe(false);
});

test("C-CODEX-31 eviction counts from the latest retirement of an alias", () => {
  const history = new CodexRootHistory();
  history.retire("repeated", "recent");
  history.retire("older", "recent");
  history.retire("repeated", "recent");
  for (let i = 0; i < 63; i++) history.retire(`later-${i}`, "recent");
  expect(history.accepts("older")).toBe(true);
  expect(history.accepts("repeated")).toBe(false);
});

test("C-CODEX-31 an end without an owner cannot authorize a retired alias", () => {
  const turns = new CodexNativeTurns(new SubmissionLedger());
  const finalize = () => {};
  const end = { phase: "end", type: "task_complete", turnId: "earlier" } as const;
  turns.disown("earlier");
  expect(turns.observeEnd(end, finalize)).toBeUndefined();
  expect(turns.observeEnd({ ...end, turnId: "fresh" }, finalize)).toBe(finalize);
  expect(turns.acceptsRootTurnId("fresh")).toBe(true);
});

test.each([
  "disown",
  "supersede",
  "replace",
])("C-CODEX-31 a provisional submit cannot authorize Stop for its successor (%s)", async (mode) => {
  const ledger = new SubmissionLedger();
  const turns = new CodexNativeTurns(ledger);
  await ledger.forwardEnter(() => {
    turns.submitted("early", ledger.pendingEnter);
    if (mode === "disown") turns.disown("early");
    if (mode === "replace") turns.submitted("later", ledger.pendingEnter);
  });
  await ledger.forwardEnter(() => {});
  expect(turns.acceptsRootTurnId("early")).toBe(false);
  expect(turns.captureStop("early")()).toBe(false);
  for (let i = 0; i < 65; i++) turns.disown(`other-${i}`);
  expect(turns.captureStop("early")()).toBe(false);
  expect(turns.captureStop("fresh")()).toBe(true);
});

test("C-CODEX-31 a held completion can retry only while its shared Enter owns the root", async () => {
  const ledger = new SubmissionLedger();
  const turns = new CodexNativeTurns(ledger);
  turns.submitted("shared", undefined);
  await ledger.forwardEnter(() => {});
  turns.noteSharedEnter("shared", ledger.current);
  expect(turns.resolveRootOwner("shared")).toBeUndefined();
  turns.observeEnd({ phase: "end", type: "turn_aborted", turnId: "shared" });
  turns.settleEnd({
    isCaughtUp: () => true,
    isInputBlocked: () => true,
    recordHold: () => {},
    apply: () => {
      throw new Error("the hold should prevent readiness");
    },
  });
  const held = turns.captureHeldEnd();
  expect(held?.()).toBe(true);
  await ledger.forwardEnter(() => {});
  expect(held?.()).toBe(false);
});

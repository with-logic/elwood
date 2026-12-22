/** Codex queue intent lifetimes are independent of ordinary Enter dispatch (C-API-73). */
import { expect, test } from "vitest";
import { registerCodexTurnReaders } from "../../src/codex/accepted-turn.ts";
import { CodexInputConfirmation } from "../../src/codex/session/input-confirmation.ts";
import { CodexNativeTurns } from "../../src/codex/session/native-turns.ts";
import { CodexQueuedPrompts } from "../../src/codex/session/queued-prompts.ts";
import type { PreparedPaste } from "../../src/core/input/paste-guard.ts";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";

test.each([
  false,
  true,
])("a rejected Tab retains intent only if its write began (%s)", async (started) => {
  const monitor = new CodexInputConfirmation({
    elwoodSessionId: "queue",
    closing: new AbortController(),
    emitWarnings: () => {},
  });
  const prepared: PreparedPaste = { queuedDraft: true };
  if (started) prepared.queuedWriteStarted = true;
  const observe = monitor.observePaste((_data, write) => write(), "again", false, prepared);
  await expect(observe("\t", () => Promise.reject(new Error("failed")))).rejects.toThrow("failed");
  expect(Boolean(monitor.takeQueued({ turnId: "next", prompt: "again" }))).toBe(started);
});

test("queue capacity rejects one write and clears as matching native turns arrive", () => {
  const queued = new CodexQueuedPrompts();
  const session = {};
  const ready = { normalizedPromptDigest: "one" };
  const { erase } = queued.record(session, "again", ready);
  expect(queued.take("one", "again")).toBe(true);
  erase?.(); // The echo already retired this intent.
  expect(queued.hasUnmatched).toBe(false);
  for (let i = 0; i < 64; i++) queued.record(session, "again", ready);
  expect(() => queued.record(session, "overflow", {})).toThrow(
    "Too many Codex prompts are waiting",
  );
  for (let i = 0; i < 64; i++) expect(queued.take("one", "again")).toBe(true);
  expect(queued.take("unknown", "unknown")).toBe(false);
  expect(queued.hasUnmatched).toBe(false);
  queued.record(session, "again", ready);
  expect(queued.take("one", "again")).toBe(true);
});

test("a matched queued echo does not classify different guidance on its turn as queued", async () => {
  const monitor = new CodexInputConfirmation({
    elwoodSessionId: "queue",
    closing: new AbortController(),
    emitWarnings: () => {},
  });
  const observe = monitor.observePaste((_data, write) => write(), "queued", false, {
    queuedDraft: true,
  });
  await observe("\t", () => {});
  const echo = { turnId: "running", prompt: "queued" };
  expect(Boolean(monitor.takeQueued(echo))).toBe(true);
  monitor.observeVerifiedRootStart("running");
  expect(Boolean(monitor.takeQueued({ ...echo }))).toBe(true);
  for (const prompt of ["guidance", "guide!"]) {
    const different: typeof echo & { submittedDigest?: string } = { turnId: "running", prompt };
    expect(Boolean(monitor.takeQueued(different))).toBe(false);
    expect(different.submittedDigest).toBeUndefined();
  }
});

test("an evicted unobserved queued start defers ownership to a later exact Enter echo", async () => {
  const ledger = new SubmissionLedger();
  const monitor = new CodexInputConfirmation({
    elwoodSessionId: "queue",
    closing: new AbortController(),
    emitWarnings: () => {},
    submissionLedger: ledger,
  });
  const forward = (_data: string, write: () => void | Promise<void>) => write();
  for (let index = 0; index < 65; index++) {
    const echo = { turnId: `queued-${index}`, prompt: `scheduled ${index}` };
    const write = monitor.observePaste(forward, echo.prompt, false, { queuedDraft: true });
    await write("\t", () => {});
    expect(Boolean(monitor.takeQueued(echo))).toBe(true);
    monitor.observeSubmit(echo, false, true);
  }
  const enter = monitor.observePaste(forward, "ordinary", false);
  await enter("\r", () => ledger.forwardEnter(() => {}));
  expect(monitor.identifyEnterFromStart("queued-0")).toBeUndefined();
  const ordinary = { turnId: "ordinary", prompt: "ordinary" };
  expect(Boolean(monitor.takeQueued(ordinary))).toBe(false);
  expect(monitor.observeSubmit(ordinary)).toBe(ledger.current);
});

test("a delayed Tab echo reusing its prior ID cannot own a younger identical Enter", async () => {
  const ledger = new SubmissionLedger();
  const turns = new CodexNativeTurns(ledger);
  const monitor = new CodexInputConfirmation({
    elwoodSessionId: "queue",
    closing: new AbortController(),
    emitWarnings: () => {},
    submissionLedger: ledger,
  });
  const forward = (_data: string, write: () => void | Promise<void>) => write();
  const submit = (turnId: string, prompt: string) => {
    expect(turns.acceptsRootTurnId(turnId)).toBe(true);
    const echo = { turnId, prompt };
    const queued = monitor.takeQueued(echo) !== undefined;
    turns.submitted(turnId, monitor.observeSubmit(echo, false, queued), queued);
    return queued;
  };
  await ledger.forwardEnter(() => {});
  turns.submitted("known-root", ledger.current);
  await ledger.forwardEnter(() => {});
  submit("prior-id", "active prompt");
  const tab = monitor.observePaste(forward, "repeated", false, { queuedDraft: true });
  await tab("\t", () => {});
  submit("intervening-id", "unrelated guidance");
  const enter = monitor.observePaste(forward, "repeated", false);
  await enter("\r", () => ledger.forwardEnter(() => {}));

  expect(submit("prior-id", "repeated")).toBe(true);
  expect(turns.resolveRootOwner("prior-id")).toBeUndefined();
});

test.each([
  true,
  false,
])("completed same-text pairs free capacity when Enter writes (%s)", async (enterWrites) => {
  const submissionLedger = new SubmissionLedger();
  const closing = new AbortController();
  const session = {
    elwoodSessionId: "capacity",
    closing,
    submissionLedger,
    emitWarnings: () => {},
  };
  registerCodexTurnReaders(session);
  const monitor = new CodexInputConfirmation(session);
  const forward = (_data: string, write: () => void | Promise<void>) => write();
  const submit = (turnId: string, prompt: string) => {
    const echo = { turnId, prompt };
    const queued = monitor.takeQueued(echo) !== undefined;
    expect(queued).toBe(true);
    expect(monitor.observeSubmit(echo, false, queued)).toBeUndefined();
    monitor.observeVerifiedRootStart(turnId);
    monitor.turnEnded();
  };
  try {
    for (let i = 0; i < 64; i++) {
      const prompt = `Message ${i}`;
      const tab = monitor.observePaste(forward, prompt, false, { queuedDraft: true });
      await tab("\t", () => {});
      const enter = monitor.observePaste(forward, prompt, false);
      if (enterWrites) await enter("\r", () => submissionLedger.forwardEnter(() => {}));
      else {
        await expect(
          enter("\r", () => {
            throw new Error("rejected before the physical key");
          }),
        ).rejects.toThrow("rejected before the physical key");
      }
      submit(`ambiguous-first-${i}`, prompt);
      expect(Boolean(monitor.takeQueued({ turnId: `ambiguous-first-${i}`, prompt }))).toBe(true);
      if (enterWrites) submit(`ambiguous-second-${i}`, prompt);
    }
    const next = monitor.observePaste(forward, "next", false, { queuedDraft: true });
    await expect(next("\t", () => {})).resolves.toBeUndefined();
  } finally {
    closing.abort();
  }
});

test("reusing the active native ID frees a completed Tab slot", async () => {
  const closing = new AbortController();
  const monitor = new CodexInputConfirmation({
    elwoodSessionId: "reused-native-id",
    closing,
    emitWarnings: () => {},
  });
  const forward = (_data: string, write: () => void | Promise<void>) => write();
  try {
    monitor.observeSubmit({ turnId: "working", prompt: "initial prompt" });
    for (let i = 0; i < 65; i++) {
      const prompt = `Queued ${i}`;
      const tab = monitor.observePaste(forward, prompt, false, { queuedDraft: true });
      await tab("\t", () => {});
      const echo = { turnId: "working", prompt };
      expect(Boolean(monitor.takeQueued(echo))).toBe(true);
      expect(monitor.observeSubmit(echo, false, true)).toBeUndefined();
      expect(Boolean(monitor.takeQueued({ ...echo }))).toBe(true);
    }
  } finally {
    closing.abort();
  }
});

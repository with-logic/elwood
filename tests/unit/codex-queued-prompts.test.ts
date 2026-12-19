/** Codex queue intent lifetimes are independent of ordinary Enter dispatch (C-API-73). */
import { expect, test } from "vitest";
import { CodexInputConfirmation } from "../../src/codex/session/input-confirmation.ts";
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
  expect(monitor.takeQueued({ turnId: "next", prompt: "again" })).toBe(started);
});

test("queue capacity rejects one write and clears as matching native turns arrive", () => {
  const queued = new CodexQueuedPrompts();
  const session = {};
  const ready = { normalizedPromptDigest: "one" };
  const erase = queued.record(session, "again", "prior", ready);
  expect(queued.take("prior", "one", "again")).toBe(false);
  expect(queued.take("next", "one", "again", true)).toBe(true);
  expect(queued.hasUnmatched).toBe(true);
  expect(queued.take("next", "one", "again")).toBe(true);
  erase?.(); // The echo already retired this intent.
  expect(queued.hasUnmatched).toBe(false);
  for (let i = 0; i < 64; i++) queued.record(session, "again", "prior", ready);
  expect(() => queued.record(session, "overflow", "prior", {})).toThrow(
    "Too many Codex prompts are waiting",
  );
  for (let i = 0; i < 64; i++) expect(queued.take("next", "one", "again")).toBe(true);
  expect(queued.take("next", "unknown", "unknown")).toBe(false);
  expect(queued.hasUnmatched).toBe(false);
  queued.record(session, "again", "prior", ready);
  expect(queued.take("next", "one", "again")).toBe(true);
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
  expect(monitor.takeQueued(echo)).toBe(true);
  monitor.observeVerifiedRootStart("running");
  expect(monitor.takeQueued({ ...echo })).toBe(true);
  expect(monitor.takeQueued({ turnId: "running", prompt: "guidance" })).toBe(false);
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
    expect(monitor.takeQueued(echo)).toBe(true);
    monitor.observeSubmit(echo, false, true);
  }
  const enter = monitor.observePaste(forward, "ordinary", false);
  await enter("\r", () => ledger.forwardEnter(() => {}));
  expect(monitor.identifyEnterFromStart("queued-0")).toBeUndefined();
  const ordinary = { turnId: "ordinary", prompt: "ordinary" };
  expect(monitor.takeQueued(ordinary)).toBe(false);
  expect(monitor.observeSubmit(ordinary)).toBe(ledger.current);
});

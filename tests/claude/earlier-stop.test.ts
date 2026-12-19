/** A delayed Claude Stop cannot end the accepted successor (PRD §6.5, §5.3). */
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import {
  failWithUnreadableMessage,
  holdReasons,
  lastDecisionReason,
  paintTurnEnd,
} from "./guidance-session-helpers.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

async function running() {
  const h = await startPromptActivitySession();
  onTestFinished(() => h.session.teardown());
  await h.session.sendPrompt("first", { inputTarget: "unchecked", sendId: "first" });
  await h.submit("first", "p1");
  const stop = (prompt_id?: string) =>
    h.hook({ hook_event_name: "Stop", prompt_id, stop_hook_active: false });
  return { ...h, stop };
}

test.each([
  false,
  true,
])("C-API-38 C-HOOK-11 late Stop preserves the next retry (guidance %s)", async (note) => {
  const { session, pty, stop, submit } = await running();
  await paintTurnEnd(session);
  expect(session.status).toBe("ready");
  await session.sendPrompt("second", { inputTarget: "unchecked", sendId: "second" });
  await submit("second", "p2");
  if (note) await submit("note", "p2");

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const interrupted = session.interrupt();
  await stop("p1");
  expect.soft(session.status).toBe("running");
  await vi.advanceTimersByTimeAsync(250);
  expect.soft(pty.writes.filter((input) => input === "\x1b")).toHaveLength(2);
  await stop("p2");
  if (note) {
    expect.soft(lastDecisionReason(session)).toBe(holdReasons.queued);
    await stop("queued");
  }
  await interrupted;
  expect(session.status).toBe("ready");
});

test.each([
  "p1",
  undefined,
  "unfamiliar",
])("C-HOOK-11 accepting a new prompt during Stop(%s) preserves its guidance", async (id) => {
  const { session, stop, submit } = await running();
  const off = session.on("hook:Stop", async () => {
    await submit("second", "p2");
    await submit("note", "p2");
    return undefined;
  });
  await stop(id);
  off();
  expect(session.status).toBe("running");
  expect(lastDecisionReason(session)).toBe("ignored: the Stop belongs to an earlier Claude prompt");
  await stop("p2");
  expect(lastDecisionReason(session)).toBe(holdReasons.queued);
  await stop("queued");
  expect(session.status).toBe("ready");
});

test("C-HOOK-11 a submit without an ID supersedes a Stop during its callbacks", async () => {
  const { session, stop, hook } = await running();
  const off = session.on("hook:Stop", async () => {
    await hook({ hook_event_name: "UserPromptSubmit", prompt: "second" });
    return undefined;
  });
  await stop();
  off();
  expect(session.status).toBe("running");
  await stop();
  expect(session.status).toBe("ready");
});

test.each([
  "p2",
  undefined,
  "unfamiliar",
])("C-HOOK-11 Stop(%s) can complete the second prompt", async (id) => {
  const { session, stop, submit } = await running();
  await submit("second", "p2");
  await stop(id);
  expect(session.status).toBe("ready");
});

test("C-HOOK-24 vetoing a successor keeps the first prompt's guidance", async () => {
  const { session, stop, submit } = await running();
  await submit("note", "p1");
  session.on("hook:UserPromptSubmit", () => ({ decision: "block", reason: "No" }));
  await submit("second", "p2");
  await stop("p1");
  expect(lastDecisionReason(session)).toBe(holdReasons.queued);
  await stop("queued");
  expect(session.status).toBe("ready");
});

test.each([
  "allowed",
  "failed open",
])("C-HOOK-24 a pending successor keeps its note across a hold (%s)", async (outcome) => {
  const { session, stop, submit } = await running();
  await submit("note", "p1");
  session.on("hook:UserPromptSubmit", async ({ prompt }) => {
    if (prompt === "second") {
      await stop("p1");
      await submit("next note", "p2");
      if (outcome === "failed open") failWithUnreadableMessage();
    }
    return undefined;
  });
  expect(await submit("second", "p2")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(lastDecisionReason(session)).toBe(holdReasons.queued);
  await stop("p2");
  expect(lastDecisionReason(session)).toBe(holdReasons.queued);
  await stop("queued");
  expect(session.status).toBe("ready");
});

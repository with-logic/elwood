/** A Claude Stop can arrive after its rendered end and the next submit (PRD §6.5, C-HOOK-11). */
import { afterEach, expect, test, vi } from "vitest";
import { holdReasons, lastDecisionReason, paintTurnEnd } from "./guidance-session-helpers.ts";
import { resetFakes } from "./helpers.ts";
import { setupClaudeReceipt } from "./session-delivery-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

async function twoTurns(raw = false) {
  const h = await setupClaudeReceipt();
  const { session, submit, hook } = h;
  await session.sendMessage("first");
  await submit("first", "p1");
  await paintTurnEnd(session);
  const renderedEnd = session.status;
  // A raw key ends receipt tracking. The two authenticated native IDs still identify the turns.
  if (raw) await session.sendKeys("\x1b[C");
  await session.sendMessage("second");
  await submit("second", "p2");
  const stop = (prompt_id?: string) =>
    hook({ hook_event_name: "Stop", prompt_id, stop_hook_active: false });
  return { ...h, stop, renderedEnd };
}

test.each([
  false,
  true,
])("C-HOOK-11 a late Stop cannot finish the next interrupt (raw input %s)", async (raw) => {
  const { session, pty, stop, renderedEnd } = await twoTurns(raw);
  expect(renderedEnd).toBe("ready");
  expect(session.status).toBe("running");
  const observed: unknown[] = [];
  session.on("hook:Stop", (event) => {
    observed.push(event["prompt_id"]);
    return undefined;
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const interrupted = session.interrupt();
  await stop("p1");
  expect(observed).toEqual(["p1"]);
  expect(session.status).toBe("running");
  await vi.advanceTimersByTimeAsync(250);
  expect(pty.writes.filter((value) => value === "\x1b")).toHaveLength(2);
  await stop("p2");
  await interrupted;
  expect(session.status).toBe("ready");
});

test("C-HOOK-11 a prior Stop cannot consume or release the active turn's guidance", async () => {
  const { session, submit, stop } = await twoTurns();
  await submit("note", "p2");
  await stop("p1");
  await stop("p2");
  expect(session.status).toBe("running");
  expect(lastDecisionReason(session)).toBe(holdReasons.queued);
  await stop("p1");
  expect(session.status).toBe("running");
  // Claude can run a queued prompt without another submit hook.
  await stop("queued");
  expect(session.status).toBe("ready");
});

test.each([
  "unknown",
  undefined,
])("C-HOOK-11 an uncorrelated Stop (%s) still ends the turn", async (id) => {
  const { session, stop } = await twoTurns();
  await stop(id);
  expect(session.status).toBe("ready");
});

test("C-HOOK-11 a later accepted prompt takes over while a Stop handler waits", async () => {
  const { session, submit, stop } = await twoTurns();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<undefined>();
  const off = session.on("hook:Stop", () => {
    entered.resolve();
    return release.promise;
  });
  const pending = stop("p2");
  await entered.promise;
  off();
  await submit("third", "p3");
  release.resolve(undefined);
  await pending;
  expect(session.status).toBe("running");
  await stop("p3");
  expect(session.status).toBe("ready");
});

test("C-HOOK-11 a rejected or subagent submit cannot disown the current Stop", async () => {
  const { session, submit, hook, stop } = await twoTurns();
  const off = session.on("hook:UserPromptSubmit", () => ({ decision: "block", reason: "No" }));
  await submit("third", "p3");
  off();
  await hook({
    hook_event_name: "UserPromptSubmit",
    agent_id: "a",
    prompt: "task",
    prompt_id: "child",
  });
  await stop("p2");
  expect(session.status).toBe("ready");
});

test("C-HOOK-11 before another submit hook the usual unheard input hold still applies", async () => {
  const { session, stop, paint } = await twoTurns();
  await stop("p2");
  await paint();
  await session.sendMessage("third");
  await stop("p1");
  expect(session.status).toBe("running");
  expect(lastDecisionReason(session)).toBe(holdReasons.unheard);
});

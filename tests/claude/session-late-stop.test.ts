/** A Claude Stop can arrive after its rendered end and the next submit (PRD §6.5, C-HOOK-11). */
import { afterEach, expect, test, vi } from "vitest";
import type { ClaudeHookEventFor } from "../../src/index.ts";
import { claudeWorkingComposer } from "../fixtures/claude-working-composer.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { holdReasons, lastDecisionReason, paintTurnEnd } from "./guidance-session-helpers.ts";
import { resetFakes } from "./helpers.ts";
import { setupClaudeReceipt } from "./session-delivery-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

type StopFields = Pick<ClaudeHookEventFor<"Stop">, "hook_event_name" | "stop_hook_active"> & {
  prompt_id: string | undefined;
};

function stopFields(prompt_id?: string): StopFields {
  return { hook_event_name: "Stop", prompt_id, stop_hook_active: false };
}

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
  const stop = (id?: string) => hook(stopFields(id));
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
  session.on("hook:Stop", (event) => void observed.push(event["prompt_id"]));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const interrupted = session.interrupt();
  void interrupted.catch(() => undefined);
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
  expect(session.statusDecisions().at(-1)).toEqual({
    evidence: "hook_turn_ended",
    from: "running",
    to: undefined,
    reason: "ignored: the Stop belongs to an earlier Claude prompt",
  });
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
  await stop("p1");
  expect(session.status).toBe("running");
  await hook({
    hook_event_name: "UserPromptSubmit",
    agent_id: "a",
    prompt: "task",
    prompt_id: "child",
  } satisfies Pick<ClaudeHookEventFor<"UserPromptSubmit">, "hook_event_name" | "prompt"> & {
    agent_id: string;
    prompt_id: string;
  });
  await stop("p1");
  expect(session.status).toBe("running");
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

test("C-HOOK-11 the previous idle paint cannot discard a submit still being screened", async () => {
  const { session, submit, hook, pty } = await setupClaudeReceipt();
  await session.sendMessage("first");
  await submit("first", "p1");
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<undefined>();
  session.on("hook:UserPromptSubmit", () => {
    entered.resolve();
    return release.promise;
  });
  const next = submit("second", "p2");
  try {
    await entered.promise;
    await paintTurnEnd(session);
    expect(session.status).toBe("ready");
  } finally {
    release.resolve(undefined);
    await next;
  }
  pty.emitData(nativeFrameOutput(claudeWorkingComposer("working-empty")));
  await session.terminal.settled();
  expect(session.status).toBe("running");
  await hook(stopFields("p1"));
  expect(session.status).toBe("running");
  await hook(stopFields("p2"));
  expect(session.status).toBe("ready");
});

test("C-HOOK-11 a stale Stop cannot claim an ID reused during its handler", async () => {
  const { session, stop, submit } = await twoTurns();
  const off = session.on("hook:Stop", async () => {
    await submit("third", "p1");
    await submit("note", "p1");
    return undefined;
  });
  await stop("p1");
  off();
  await stop("p1");
  expect(session.status).toBe("running");
  expect(lastDecisionReason(session)).toBe(holdReasons.queued);
  await stop("queued");
  expect(session.status).toBe("ready");
});

test("C-HOOK-11 callback input supersedes even a delayed Stop decision", async () => {
  const { session, pty, stop } = await twoTurns();
  pty.emitData(nativeFrameOutput(claudeWorkingComposer("working-empty")));
  await session.terminal.settled();
  let before = 0;
  session.on("hook:Stop", async () => {
    await session.sendGuidance("note");
    before = session.statusDecisions().length;
    return undefined;
  });
  await stop("p1");
  expect(before).toBeGreaterThan(0);
  expect(session.statusDecisions().slice(before)).toEqual([]);
});

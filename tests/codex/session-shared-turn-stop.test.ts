/** A delivered explicit Enter can share the active Codex root (C-CODEX-31). */
import { expect, test, vi } from "vitest";
import type { CodexHookEventFor } from "../../src/index.ts";
import { paste } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { idle, permissionHooks } from "./permission-turn-harness.ts";
import { recordedSuccessor } from "./rollout-successor-fixture.ts";
import { workingTurn } from "./shared-turn-harness.ts";

const roots = ["verified", "submit_only"] as const;

test.each(roots)("C-CODEX-31 Stop settles without a repaint (%s)", async (initial) => {
  const h = await workingTurn(initial);
  await h.sendAndEcho("follow-up");
  expect(ptys[0]!.writes).toEqual([paste("start"), "\r", paste("follow-up"), "\r"]);
  expect(h.receipts).toMatchObject(
    ["start", "follow-up"].map((sendId) => ({ sendId, outcome: "delivered", turnId: h.turnId })),
  );
  expect(h.events).toEqual(["running"]);
  expect((await h.stopHook(h.turnId)).exitCode).toBe(0);
  expect(h.session.status).toBe("ready");
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running", "ready"]);
});

test("C-CODEX-31 a Stop before the shared echo cannot acquire it during its handler", async () => {
  const h = await workingTurn();
  await h.enter("follow-up");
  const off = h.session.on("hook:Stop", async () => {
    await h.submit("follow-up");
    return undefined;
  });
  await h.stopHook(h.turnId);
  off();
  expect(h.receipts.at(-1)).toMatchObject({ sendId: "follow-up", outcome: "delivered" });
  expect(h.events).toEqual(["running"]);
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running", "ready"]);
});

test("C-CODEX-31 a newer Enter supersedes the shared Stop owner", async () => {
  const h = await workingTurn();
  await h.sendAndEcho("follow-up");
  await h.enter("next");
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running"]);
  await h.submit("next");
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running", "ready"]);
});

test.each(roots)("C-CODEX-31 Stop scans for a successor (%s)", async (initial) => {
  const h = await workingTurn(initial);
  await h.sendAndEcho("follow-up");
  const next = recordedSuccessor();
  h.append(h.root.end, next.start);
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running"]);
  await h.stopHook(next.start.payload.turn_id);
  expect(h.events).toEqual(["running", "ready"]);
});

test.each([
  "Stop",
  "rollout",
])("C-CODEX-31 a shared %s cannot clear a live permission hold", async (source) => {
  const h = await workingTurn();
  await h.sendAndEcho("follow-up");
  const { tool } = permissionHooks(h, h.turnId);
  const endings = () =>
    h.session.statusDecisions().filter((d) => d.evidence === "rollout_turn_ended");
  expect((await tool("PermissionRequest")).exitCode).toBe(0);
  if (source === "Stop") {
    await h.stopHook("other");
    await h.stopHook(h.turnId);
    const stops = h.session.statusDecisions().filter((d) => d.evidence === "hook_turn_ended");
    expect(stops).toMatchObject([
      { to: undefined, reason: "ignored: the Stop no longer owns the current Codex submission" },
      { to: undefined, reason: "ignored: a permission held input during Stop" },
    ]);
  } else {
    h.append(h.root.end);
    await h.poll();
    await h.poll();
    expect(endings()).toMatchObject([{ to: undefined, reason: "ignored: input is still blocked" }]);
  }
  expect(h.events).toEqual(["running"]);
  expect((await tool("PostToolUse")).exitCode).toBe(0);
  if (source === "Stop") {
    expect(h.events).toEqual(["running"]);
    await h.stopHook(h.turnId);
  } else {
    await h.poll();
    expect(endings()).toMatchObject([{ to: undefined }, { to: "ready" }]);
  }
  expect(h.events).toEqual(["running", "ready"]);
});

test("C-CODEX-31 another agent's Stop and a blocked Stop cannot finish the shared prompt", async () => {
  const h = await workingTurn();
  await h.sendAndEcho("follow-up");
  const observe = vi.fn(() => undefined);
  const offChild = h.session.on("hook:Stop", observe);
  const reply = await ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
    hook_event_name: "Stop",
    session_id: "codex-1",
    cwd: h.cwd,
    turn_id: h.turnId,
    agent_id: "child",
    stop_hook_active: false,
  } satisfies CodexHookEventFor<"Stop"> & { readonly agent_id: string });
  offChild();
  expect(reply.exitCode).toBe(0);
  expect(observe).toHaveBeenCalledWith(expect.objectContaining({ agent_id: "child" }));
  expect(h.events).toEqual(["running"]);
  const off = h.session.on("hook:Stop", () => ({ decision: "block", reason: "continue" }));
  await h.stopHook(h.turnId);
  off();
  expect(h.events).toEqual(["running"]);
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running", "ready"]);
});

test("C-CODEX-31 a delayed start cannot replace a shared prompt awaiting its verified start", async () => {
  const h = await workingTurn("submit_only");
  await h.sendAndEcho("follow-up");
  h.append(recordedSuccessor("delayed").start);
  await h.stopHook("delayed");
  expect(h.events).toEqual(["running"]);
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running", "ready"]);
});

test("C-CODEX-31 an authorized shared Stop loses ownership while its handler waits", async () => {
  const h = await workingTurn();
  await h.sendAndEcho("follow-up");
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<undefined>();
  const off = h.session.on("hook:Stop", () => {
    entered.resolve();
    return release.promise;
  });
  const stop = h.stopHook(h.turnId);
  try {
    await entered.promise;
    await h.enter("next");
  } finally {
    off();
    release.resolve(undefined);
    expect((await stop).exitCode).toBe(0);
  }
  expect(h.events).toEqual(["running"]);
  await h.submit("next");
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running", "ready"]);
});

test("C-CODEX-31 the matching start verifies a shared root after its echo", async () => {
  const h = await workingTurn("submit_only");
  await h.sendAndEcho("follow-up");
  const before = h.session.statusDecisions().length;
  h.append(h.root.start);
  await h.poll();
  expect(h.session.statusDecisions().slice(before)).toMatchObject([
    { evidence: "rollout_turn_started" },
  ]);
  const next = recordedSuccessor();
  h.append(next.start);
  await h.poll();
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running"]);
  await h.stopHook(next.start.payload.turn_id);
  expect(h.events).toEqual(["running", "ready"]);
});

test("C-CODEX-31 clearing a permission inside Stop keeps queued input held", async () => {
  const h = await workingTurn("submit_only");
  await h.sendAndEcho("follow-up");
  const { tool } = permissionHooks(h, h.turnId);
  await tool("PermissionRequest");
  const before = ptys[0]!.writes.length;
  const next = h.session.sendMessage("next");
  const off = h.session.on("hook:Stop", async () => {
    await tool("PostToolUse");
    return undefined;
  });
  await h.stopHook(h.turnId);
  off();
  const decision = h.session.statusDecisions().at(-1);
  expect(decision?.reason).toBe("ignored: a permission held input during Stop");
  await vi.advanceTimersByTimeAsync(500);
  expect(h.events).toEqual(["running"]);
  expect(ptys[0]!.writes).toHaveLength(before);
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running", "ready"]);
  await h.paint(idle);
  await vi.advanceTimersByTimeAsync(500);
  expect(ptys[0]!.writes.slice(before)).toEqual([paste("next"), "\r"]);
  await next;
});

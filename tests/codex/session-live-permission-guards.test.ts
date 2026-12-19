/** Live Codex turn evidence cannot release input held by another permission (C-ATTN-02). */
import { expect, test, vi } from "vitest";
import type { ElwoodSessionStatus } from "../../src/index.ts";
import { workingComposer } from "../fixtures/owned-turn/composer.ts";
import { approval } from "./approval-frame.ts";
import { paste } from "./backstop-harness.ts";
import { idle, permissionTurn } from "./permission-turn-harness.ts";

async function liveTurn(scenario?: Parameters<typeof permissionTurn>[0]) {
  const h = await permissionTurn(scenario);
  await h.attach();
  await h.paint(idle);
  const first = h.session.sendPrompt("first", { inputTarget: "unchecked" });
  await h.poll();
  await first;
  const statuses: ElwoodSessionStatus[] = [];
  h.session.on("status", ({ status }) => statuses.push(status));
  return { ...h, statuses };
}

const sources = ["rollout", "menu", "tool", "stop"] as const;
test.each(sources)("C-ATTN-02 another permission outlives %s clearance", async (source) => {
  const h = await liveTurn(source === "stop" ? "plain-turn" : "esc-interrupt");
  await h.tool("PermissionRequest", "other");
  await h.submit();
  await h.start();
  await h.paint(idle); // A queued send needs a composer drawn since the first physical Enter.
  await h.tool("PermissionRequest");
  expect(h.session.status).toBe("blocked");
  const before = h.pty.writes.length;
  const next = h.session.sendMessage("next");
  void next.catch(() => undefined);
  if (source === "menu") await h.paint(approval);
  if (source === "tool") await h.tool("PostToolUse");
  h.end();
  switch (source) {
    case "rollout":
    case "menu":
    case "tool":
      await h.poll();
      break;
    case "stop":
      // Stop scans the ending itself. No follow-up poll can stand in for the hook.
      await h.stopHook(h.turn);
      expect(h.session.statusDecisions()).toContainEqual(
        expect.objectContaining({
          evidence: "hook_turn_ended",
          to: undefined,
          reason: expect.stringContaining("permission"),
        }),
      );
      break;
  }
  if (source === "menu") await h.paint(idle);
  expect(h.statuses.includes("ready")).toBe(false);
  expect(h.session.status).toBe("running");
  expect(h.pty.writes.slice(before)).toEqual([]);
  if (source === "tool")
    expect(
      h.session.statusDecisions().filter((d) => d.evidence === "rollout_turn_ended"),
    ).toHaveLength(1);
  await h.tool("PostToolUse", "other");
  await vi.advanceTimersByTimeAsync(750);
  expect(h.statuses.includes("ready")).toBe(true);
  expect(h.pty.writes.slice(before)).toEqual([paste("next"), "\r"]);
  await next;
});

test.each([
  false,
  true,
])("C-ATTN-02 arbitration during rendered idle (pending ending: %s)", async (verified) => {
  const h = await liveTurn();
  const decision = Promise.withResolvers<{ behavior: "allow" }>();
  const entered = Promise.withResolvers<void>();
  h.session.on("hook:PermissionRequest", () => {
    entered.resolve();
    return decision.promise;
  });
  const pending = h.tool("PermissionRequest", "other");
  const before = h.pty.writes.length;
  const next = h.session.sendMessage("next");
  void next.catch(() => undefined);
  try {
    await entered.promise;
    await h.submit();
    await h.start();
    await h.paint(workingComposer("codex"));
    if (verified) h.end();
    await h.paint(idle);
    await h.poll();
    const rendered = h.session
      .statusDecisions()
      .findLast((d) => d.evidence === "rendered_turn_ended");
    expect(rendered).toMatchObject(
      verified ? { to: undefined, reason: expect.stringContaining("permission") } : { to: "ready" },
    );
    expect(h.statuses.includes("ready")).toBe(!verified);
    expect(h.pty.writes.slice(before)).toEqual([]);
  } finally {
    decision.resolve({ behavior: "allow" });
    await pending;
  }
  await vi.advanceTimersByTimeAsync(750);
  expect(h.statuses.includes("ready")).toBe(true);
  expect(h.pty.writes.slice(before)).toEqual([paste("next"), "\r"]);
  await next;
});

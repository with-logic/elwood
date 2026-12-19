/** Live Codex turn evidence cannot release input held by another permission (C-ATTN-02). */
import { expect, test, vi } from "vitest";
import { workingComposer } from "../fixtures/owned-turn/composer.ts";
import { approval } from "./approval-frame.ts";
import { paste } from "./backstop-harness.ts";
import { idle, permissionTurn } from "./permission-turn-harness.ts";

async function liveTurn() {
  const h = await permissionTurn();
  await h.attach();
  await h.paint(idle);
  const first = h.session.sendPrompt("first", { inputTarget: "unchecked" });
  await h.poll();
  await first;
  const statuses: string[] = [];
  h.session.on("status", ({ status }) => statuses.push(status));
  return { ...h, statuses };
}

const sources = ["rollout", "menu", "tool", "stop"];
test.each(sources)("C-ATTN-02 another permission outlives %s clearance", async (source) => {
  const h = await liveTurn();
  await h.tool("PermissionRequest", "other");
  await h.submit();
  await h.start();
  await h.tool("PermissionRequest");
  if (source === "menu") await h.paint(approval);
  expect(h.session.status).toBe("blocked");
  const before = h.pty.writes.length;
  const next = h.session.sendPrompt("next", { inputTarget: "unchecked" });
  void next.catch(() => undefined);
  if (source === "tool") await h.tool("PostToolUse");
  if (source === "stop") await h.stopHook(h.turn);
  h.end();
  await h.poll();
  if (source === "menu") await h.paint(idle);
  expect(h.statuses).not.toContain("ready");
  expect(h.session.status).toBe("running");
  expect(h.pty.writes.slice(before)).toEqual([]);
  if (source === "tool")
    expect(
      h.session.statusDecisions().filter((d) => d.evidence === "rollout_turn_ended"),
    ).toHaveLength(1);
  await h.tool("PostToolUse", "other");
  await vi.advanceTimersByTimeAsync(750);
  expect(h.statuses).toContain("ready");
  expect(h.pty.writes.slice(before)).toEqual([paste("next"), "\r"]);
  await next;
});

test("C-ATTN-02 a pending private permission holds a rendered turn end", async () => {
  const h = await liveTurn();
  const decision = Promise.withResolvers<{ behavior: "allow" }>();
  const entered = Promise.withResolvers<void>();
  h.session.on("hook:PermissionRequest", () => {
    entered.resolve();
    return decision.promise;
  });
  const pending = h.tool("PermissionRequest", "other");
  try {
    await entered.promise;
    await h.submit();
    await h.start();
    await h.paint(workingComposer("codex"));
    await h.paint(idle);
    expect(h.session.statusDecisions()).toContainEqual(
      expect.objectContaining({
        evidence: "rendered_turn_ended",
        to: undefined,
        reason: expect.stringContaining("permission"),
      }),
    );
    expect(h.statuses).not.toContain("ready");
  } finally {
    decision.resolve({ behavior: "allow" });
    await pending;
  }
  h.end();
  await h.poll();
  expect(h.session.status).toBe("ready");
});

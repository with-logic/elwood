/** A Codex Stop can own permissions received before the submit hook (C-ATTN-02). */
import { deepStrictEqual } from "node:assert";
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste } from "./backstop-harness.ts";
import { firstPermissionPrompt } from "./permission-turn-harness.ts";

async function enter() {
  const h = await firstPermissionPrompt("esc-interrupt", "first");
  const identify = async () => {
    await h.submit();
    await h.start();
  };
  const next = () => {
    const before = h.pty.writes.length;
    const sent = h.session.sendPrompt("next", { inputTarget: "unchecked", sendId: "next" });
    void sent.catch(() => undefined);
    return {
      async held() {
        await vi.advanceTimersByTimeAsync(500);
        deepStrictEqual(h.pty.writes.slice(before), []);
      },
      async released() {
        await vi.advanceTimersByTimeAsync(500);
        deepStrictEqual(h.pty.writes.slice(before), [paste("next"), "\r"]);
        await sent;
      },
    };
  };
  return { ...h, identify, next, stop: () => h.stopHook(h.turn) };
}

const oversizedId = "x".repeat(256 + 1);
test.each([
  ["keyed", "early"],
  ["oversized tool ID", oversizedId],
])("C-ATTN-02 an owning Stop releases early holds (%s)", async (_case, key) => {
  const h = await enter();
  await h.tool("PermissionRequest", h.turn, key);
  await h.tool("PermissionRequest", h.turn, `${key}2`);
  await h.identify();
  const next = h.next();
  await next.held();
  await h.stop();
  expect(h.session.status).toBe("ready");
  await next.released();
});

test("C-ATTN-02 an owning Stop releases early holds when its scan ends a later request", async () => {
  const h = await enter();
  await h.tool("PermissionRequest", h.turn, "early");
  await h.identify();
  await h.tool("PermissionRequest", h.turn, "later");
  expect(h.session.status).toBe("blocked");
  const next = h.next();
  await next.held();
  h.end();
  await h.stop();
  await next.released();
});

test("C-ATTN-02 a matching Stop cannot discard mixed unkeyed holds", async () => {
  const h = await enter();
  await h.tool("PermissionRequest", h.turn, oversizedId);
  await h.tool("PermissionRequest", "other", oversizedId);
  await h.identify();
  await h.stop();
  const next = h.next();
  await next.held();
  await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/interrupted-70")));
  await next.released();
});

test("C-ATTN-02 a matching Stop cannot discard mixed early holds", async () => {
  const h = await enter();
  await h.tool("PermissionRequest");
  await h.tool("PermissionRequest", "other");
  await h.identify();
  await h.stop();
  const next = h.next();
  await h.tool("PostToolUse", "other");
  await next.held();
  await h.tool("PostToolUse");
  await next.released();
});

test("C-ATTN-02 a Stop received before identification cannot release early requests", async () => {
  const h = await enter();
  await h.tool("PermissionRequest");
  const off = h.session.on("hook:Stop", async () => {
    await h.identify();
    return undefined;
  });
  await h.stop();
  off();
  expect(h.session.statusDecisions()).toContainEqual(
    expect.objectContaining({
      evidence: "hook_turn_ended",
      reason: "ignored: a permission held input during Stop",
    }),
  );
  const next = h.next();
  await next.held();
  await h.stop();
  await next.released();
});

test("C-ATTN-02 a steering Enter preserves the submission but separates its Stop", async () => {
  const h = await enter();
  await h.tool("PermissionRequest");
  await h.identify();
  if (!(h.session instanceof CodexSessionImpl)) throw new Error("Expected a Codex session");
  const ledger = h.session.submissionLedger;
  const owner = ledger.current;
  await ledger.forwardEnter(() => {}, true);
  expect(ledger.current).toBe(owner);
  await h.stop();
  const next = h.next();
  await next.held();
  await h.tool("PostToolUse");
  await next.released();
});

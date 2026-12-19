/** Verified Codex endings can own requests made before prompt identification (C-ATTN-02). */
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { paste } from "./backstop-harness.ts";
import { firstPermissionPrompt } from "./permission-turn-harness.ts";
import { boundaries } from "./rollout-successor-fixture.ts";

test.each([
  "submit",
  "request only",
  "later approval",
])("C-ATTN-02 a fresh abort releases early holds (path on %s)", async (source) => {
  const h = await firstPermissionPrompt();
  await h.tool("PermissionRequest", h.turn, "first");
  await h.tool("PermissionRequest", h.turn, "second");
  if (source === "request only")
    await h.pty.dispatchHook(h.session.elwoodSessionId, {
      hook_event_name: "UserPromptSubmit",
      turn_id: h.turn,
      cwd: h.cwd,
      session_id: "codex-1",
      prompt: "first",
    });
  else await h.submit();
  await h.start();
  if (source === "later approval") await h.tool("PermissionRequest", h.turn, "third");
  const statuses: string[] = [];
  h.session.on("status", ({ status }) => statuses.push(status));
  const before = h.pty.writes.length;
  const next = h.session.sendPrompt("next", { inputTarget: "unchecked" });
  void next.catch(() => undefined);
  h.append({
    ...boundaries("esc-interrupt").end,
    timestamp: new Date(Date.now() - 1000).toISOString(),
  });
  await h.poll();
  expect(h.session.status).toBe(source === "later approval" ? "blocked" : "running");
  expect(h.pty.writes.slice(before)).toEqual([]);
  expect(statuses).not.toContain("ready");
  h.end();
  await h.poll();
  expect(statuses.filter((value) => value === "ready")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(500);
  expect(h.pty.writes.slice(before)).toEqual([paste("next"), "\r"]);
  await next;
});

test("C-ATTN-02 a steering Enter during abort delivery preserves the early hold", async () => {
  const h = await firstPermissionPrompt();
  await h.tool("PermissionRequest");
  await h.submit();
  await h.start();
  if (!(h.session instanceof CodexSessionImpl)) throw new Error("Expected a Codex session");
  const ledger = h.session.submissionLedger;
  const off = h.session.on("codex:transcript", () => void ledger.forwardEnter(() => {}, true));
  h.end();
  await h.poll();
  off();
  const before = h.pty.writes.length;
  const next = h.session.sendPrompt("next", { inputTarget: "unchecked" });
  void next.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(500);
  expect(h.pty.writes.slice(before)).toEqual([]);
  await h.tool("PostToolUse");
  await vi.advanceTimersByTimeAsync(500);
  expect(h.pty.writes.slice(before)).toEqual([paste("next"), "\r"]);
  await next;
});

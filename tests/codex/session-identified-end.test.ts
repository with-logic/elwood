/** Verified Codex endings can own requests made before prompt identification (C-ATTN-02). */
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { paste } from "./backstop-harness.ts";
import { firstPermissionPrompt } from "./permission-turn-harness.ts";

test.each([
  { path: "submit", later: false },
  { path: "early permission", later: false },
  { path: "early permission", later: true },
  { path: "later permission", later: true },
])("C-ATTN-02 a fresh abort releases early holds (path only on $path, later approval: $later)", async ({
  path,
  later,
}) => {
  const h = await firstPermissionPrompt();
  await h.tool("PermissionRequest", h.turn, "first", path === "early permission");
  await h.tool("PermissionRequest", h.turn, "second", false);
  await h.submit(path === "submit");
  await h.start();
  if (later) await h.tool("PermissionRequest", h.turn, "third", path === "later permission");
  const statuses: string[] = [];
  h.session.on("status", ({ status }) => statuses.push(status));
  const before = h.pty.writes.length;
  const next = h.session.sendPrompt("next", { inputTarget: "unchecked" });
  void next.catch(() => undefined);
  h.end(Date.now() - 1000);
  await h.poll();
  expect(h.session.status).toBe(later ? "blocked" : "running");
  expect(h.pty.writes.slice(before)).toEqual([]);
  expect(statuses).not.toContain("ready");
  h.end();
  await h.poll();
  expect(statuses.filter((value) => value === "ready")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(500);
  expect(h.pty.writes.slice(before)).toEqual([paste("next"), "\r"]);
  await next;
});

test.each([
  "steering Enter",
  "mixed holds",
  "missing path",
])("C-ATTN-02 an abort preserves the early hold with a %s", async (guard) => {
  const h = await firstPermissionPrompt();
  const withPath = guard !== "missing path";
  await h.tool("PermissionRequest", h.turn, h.turn, withPath);
  if (guard === "mixed holds") await h.tool("PermissionRequest", "other");
  await h.submit(withPath);
  await h.start();
  if (!(h.session instanceof CodexSessionImpl)) throw new Error("Expected a Codex session");
  const ledger = h.session.submissionLedger;
  const off = h.session.on("codex:transcript", () => {
    if (guard === "steering Enter") void ledger.forwardEnter(() => {}, true);
  });
  h.end();
  await h.poll();
  off();
  if (guard === "mixed holds") await h.tool("PostToolUse", "other");
  expect(h.session.status).toBe("running");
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

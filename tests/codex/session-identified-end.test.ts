/** Verified Codex endings can own requests made before prompt identification (C-ATTN-02). */
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { firstPermissionPrompt, idle } from "./permission-turn-harness.ts";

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
  const next = h.next();
  h.end(Date.now() - 1000);
  await h.poll();
  expect(h.session.status).toBe(later ? "blocked" : "running");
  next.heldNow();
  expect(statuses).not.toContain("ready");
  h.end();
  await h.poll();
  expect(statuses.filter((value) => value === "ready")).toHaveLength(1);
  await next.released();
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
  const next = h.next();
  await next.held();
  await h.tool("PostToolUse");
  await next.released();
});

test("C-ATTN-02 a verified start can identify an early permission without a submit hook", async () => {
  const h = await firstPermissionPrompt();
  await h.tool("PermissionRequest");
  await h.start();
  const statuses: string[] = [];
  h.session.on("status", ({ status }) => statuses.push(status));
  const next = h.next();
  await next.held();
  h.end();
  await h.poll();
  expect(statuses.filter((status) => status === "ready")).toHaveLength(1);
  // Without a submit hook, the separate draft gate needs both expiry and
  // a fresh empty composer (§5.3). Neither event identifies the permission.
  await vi.advanceTimersByTimeAsync(5_000);
  next.heldNow();
  await h.paint(idle);
  await next.released();
});

/**
 * Conformance tests for Claude conversation compaction.
 * Covers PRD §5.3 and C-API-22.
 */

import { afterEach, describe, expect, test } from "vitest";
import { startClaude } from "../../src/index.ts";
import { installFakes, ptys, resetFakes, showComposer, tempDir } from "./helpers.ts";

afterEach(resetFakes);

const instructionsLoaded = (cwd: string) => ({
  hook_event_name: "InstructionsLoaded",
  session_id: "claude-1",
  cwd,
  file_path: "/tmp/CLAUDE.md",
  memory_type: "Project",
  load_reason: "session_start",
});

describe("ClaudeSessionApi compact", () => {
  test("C-API-22 compact types /compact after readiness and resolves on PostCompact", async () => {
    const cwd = tempDir();
    installFakes();
    const session = await startClaude({ cwd });
    const compacted = session.compact();
    expect(ptys[0]!.writes).toEqual([]);
    await ptys[0]!.dispatchHook(session.elwoodSessionId, instructionsLoaded(cwd));
    await expect.poll(() => ptys[0]!.writes.length).toBe(2);
    expect(ptys[0]!.writes).toEqual(["/compact", "\r"]);
    await ptys[0]!.dispatchHook(session.elwoodSessionId, {
      hook_event_name: "PostCompact",
      session_id: "claude-1",
      cwd,
      trigger: "manual",
      compact_summary: "summary",
    });
    await compacted;
    expect(session.status).toBe("ready");
    // Command submissions do not consume readiness: a queued message after a
    // command submits without waiting for another readiness signal.
    showComposer();
    await session.sendMessage("hello after compact");
    expect(ptys[0]!.writes).toContain("\u001b[200~hello after compact\u001b[201~");
  });

  test("C-API-22 compact rejects with compact_failed when no PostCompact arrives", async () => {
    const cwd = tempDir();
    installFakes();
    const session = await startClaude({ cwd });
    await ptys[0]!.dispatchHook(session.elwoodSessionId, instructionsLoaded(cwd));
    const compacted = session.compact({ timeoutMs: 1_000 });
    // Observe the expected rejection before polling can yield beyond the deadline.
    const rejected = expect(compacted).rejects.toMatchObject({ code: "compact_failed" });
    // Command text, deferred command Enter, and the popup-recovery nudge Enter.
    await expect.poll(() => ptys[0]!.writes.length, { timeout: 2_000 }).toBe(3);
    expect(ptys[0]!.writes).toEqual(["/compact", "\r", "\r"]);
    await rejected;
  });

  test("C-API-22 timed-out compact is removed before readiness arrives", async () => {
    const cwd = tempDir();
    installFakes();
    const session = await startClaude({ cwd });
    await expect(session.compact({ timeoutMs: 10 })).rejects.toMatchObject({
      code: "compact_failed",
    });
    await ptys[0]!.dispatchHook(session.elwoodSessionId, instructionsLoaded(cwd));
    showComposer();
    await session.sendMessage("hello after timeout");
    expect(ptys[0]!.writes).not.toContain("/compact");
    expect(ptys[0]!.writes).toContain("\u001b[200~hello after timeout\u001b[201~");
  });

  test("C-API-22 compact rejects with session_not_running when the session stops first", async () => {
    const cwd = tempDir();
    installFakes();
    const session = await startClaude({ cwd });
    const compacted = session.compact();
    const rejected = expect(compacted).rejects.toMatchObject({ code: "session_not_running" });
    await session.stop();
    await rejected;
  });
});

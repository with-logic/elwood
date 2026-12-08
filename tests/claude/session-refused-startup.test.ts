/**
 * A readiness hook that fires while a screen on Claude's startup refusal list is up marks nothing
 * and writes nothing, before the readiness deadline too; Claude's composer after it releases the
 * queued input once (PRD §5.3, §5.4, C-ATTN-14). Real Claude 2.1.339 fires no hook under these
 * screens (`docs/cli-behavior.md`), so the hook here stands for a version that would.
 */
import { afterEach, expect, test, vi } from "vitest";
import type { ClaudeSessionApi } from "../../src/index.ts";
import { startClaude } from "../../src/index.ts";
import { claudeComposer, claudeTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: ClaudeSessionApi[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

async function paint(session: ClaudeSessionApi, bytes: string): Promise<void> {
  ptys[0]!.emitData(`\u001b[2J\u001b[H${bytes}`);
  const settled = session.terminal.settled();
  await vi.advanceTimersByTimeAsync(0);
  await settled;
}

test.each([
  ["MCP server checklist", "mcp-servers-100"],
  ["MCP server checklist at 40 columns", "mcp-servers-40"],
  ["text-style picker at 40 columns", "text-style-40"],
  ["API key question", "api-key-100"],
  ["login method choice", "login-method-100"],
])("C-ATTN-14 InstructionsLoaded under Claude's %s writes nothing until its composer", async (_, capture) => {
  installFakes();
  const session = await startClaude({ cwd: tempDir() });
  sessions.push(session);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  const sent = session.sendMessage("hello");
  await paint(session, tty(capturedFrame(`claude-2.1.339/startup/${capture}`).trimEnd()));
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "InstructionsLoaded",
    session_id: "claude-1",
    cwd: session.cwd,
    file_path: "/tmp/CLAUDE.md",
    memory_type: "Project",
    load_reason: "session_start",
  });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(ptys[0]!.writes).toEqual([]);
  expect(session.status).not.toBe("ready");
  await paint(session, claudeTty(claudeComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(ptys[0]!.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
});

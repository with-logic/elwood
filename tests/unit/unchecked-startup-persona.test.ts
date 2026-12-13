/** A startup persona owns the first physical submission across ready-listener reentry (C-API-21/80). */
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import type { ElwoodAgentSession } from "../../src/core/agent-session.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});
const persona = "\x1b[200~first\x1b[201~";
async function readyListenerFixture(agent: "claude" | "codex") {
  const { facade, helper, cwd } = createFacadeFixture(agent, { persona: "first" });
  const session: ElwoodAgentSession = await facade.start();
  onTestFinished(async () => {
    vi.useRealTimers();
    await facade.teardown();
  });
  vi.useFakeTimers();
  const pty = helper.ptys[0]!;
  let sent: Promise<void> | undefined;
  session.on("status", ({ status }) => {
    if (status === "ready" && !sent) {
      sent = session.sendPrompt("second", { inputTarget: "unchecked", startupWaitMs: 0 });
      void sent.catch(() => undefined);
    }
  });
  const ready = async () => {
    pty.emitData(emptyComposer(agent));
    await nativeHooks(agent, session, cwd, pty).ready();
    await vi.advanceTimersByTimeAsync(500);
  };
  return { pty, ready, sent: () => sent! };
}

test.each([
  "claude",
  "codex",
] as const)("C-API-21 %s first-ready observer submits after the persona Enter", async (agent) => {
  const { pty, ready, sent } = await readyListenerFixture(agent);
  await ready();
  expect(sent()).toBeDefined();
  await sent();
  expect(pty.writes).toEqual([persona, "\r", "\x1b[200~second\x1b[201~", "\r"]);
});

test("C-API-21 first-ready observer receives the persona write failure", async () => {
  const { pty, ready, sent } = await readyListenerFixture("claude");
  pty.failOnWrite = persona;
  await ready();
  expect(sent()).toBeDefined();
  expect(pty.writes).toEqual(["\x15\x0b"]); // Only failed-draft cleanup reached the PTY.
  pty.emitData(emptyComposer("claude"));
  await vi.advanceTimersByTimeAsync(500);
  await expect(sent()).rejects.toThrow("terminal disposed");
});

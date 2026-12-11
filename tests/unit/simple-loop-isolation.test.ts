/** Real facade and loop scheduling share one caller boundary (PRD §5.8/§5.9, C-API-48). */

import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodAgentSession } from "../../src/core/agent-session.ts";
import { emptyComposer, workingComposer } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";

import { advanceUntil } from "../helpers/advance-until.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});

test.each([
  { agent: "codex", queued: false },
  { agent: "codex", queued: true },
  { agent: "claude", queued: false },
  { agent: "claude", queued: true },
] as const)("C-API-48 $agent loops wait through caller recovery and queued successor=$queued", async ({
  agent,
  queued,
}) => {
  const {
    helper: harness,
    cwd,
    facade,
  } = createFacadeFixture(agent, { initialSize: { cols: 200, rows: 32 } });
  const { ptys } = harness;
  const confirmInput = async (enters: number) => {
    await advanceUntil(() => ptys[0]!.writes.filter((write) => write === "\r").length === enters, {
      timeoutMs: 3_000,
    });
    // Awaited ergonomic writes need actual post-Enter empty-input evidence.
    ptys[0]!.emitData(emptyComposer(agent));
    await vi.advanceTimersByTimeAsync(1_000);
  };
  let pending: Promise<unknown> | undefined;
  let firstSettled = false;
  let successor: Promise<unknown> | undefined;
  try {
    const live: ElwoodAgentSession = await facade.start();
    await nativeHooks(agent, live, cwd, ptys[0]!).ready();
    await live.waitForStatus((status) => status === "ready", 5_000);
    const send = vi.spyOn(live, "sendMessage");
    vi.useFakeTimers();
    // Delay render completion while preserving the renderer's synchronous PTY dispatch.
    const write = live.terminal.xterm.write.bind(live.terminal.xterm);
    const parserBatchDelayMs = 200;
    vi.spyOn(live.terminal.xterm, "write").mockImplementation((data, done) => {
      write(data, () => setTimeout(() => done?.(), parserBatchDelayMs));
    });
    await facade.createLoop({ mode: "fixed", intervalMs: 60_000, message: "check" });
    let fired = false;
    live.on("loop", (event) => {
      if (event.kind === "fired") fired = true;
    });
    pending = facade
      .send("check")
      .catch((error: unknown) => error)
      .finally(() => {
        firstSettled = true;
      });
    if (queued) successor = facade.send("successor").catch((error: unknown) => error);
    await confirmInput(1);
    await vi.advanceTimersByTimeAsync(70_000);
    expect(send).toHaveBeenCalledOnce();
    // A method call does not prove the initial Enter completed before native output.
    await send.mock.results[0]!.value;
    const paint = async (working: boolean) => {
      ptys[0]!.emitData(working ? workingComposer(agent) : emptyComposer(agent));
      // A later clear-screen frame must not overtake this frame's observation.
      const rendered = live.terminal.settled();
      await vi.advanceTimersByTimeAsync(parserBatchDelayMs + 1);
      await rendered;
    };
    await paint(true);
    await paint(false);
    await advanceUntil(() => send.mock.calls.length === 2, { timeoutMs: 3_000 });
    expect(fired).toBe(false);
    await confirmInput(2);
    await send.mock.results[1]!.value;
    await ptys[0]!.dispatchHook(live.elwoodSessionId, {
      hook_event_name: "UserPromptSubmit",
      session_id: `${agent}-1`,
      cwd,
      prompt: "check",
      turn_id: "caller-turn",
    });
    await paint(true);
    await paint(false);
    expect(fired).toBe(false);
    await vi.advanceTimersByTimeAsync(2100);
    expect(firstSettled).toBe(true);
    await expect(pending).resolves.toBe("");
    if (queued) {
      await advanceUntil(() => send.mock.calls.length === 3, { timeoutMs: 3_000 });
      expect(fired).toBe(false);
      await confirmInput(3);
      await send.mock.results[2]!.value;
      await ptys[0]!.dispatchHook(live.elwoodSessionId, {
        hook_event_name: "UserPromptSubmit",
        session_id: `${agent}-1`,
        cwd,
        prompt: "successor",
        turn_id: "successor-turn",
      });
      await paint(true);
      await paint(false);
      await vi.advanceTimersByTimeAsync(2100);
      await expect(successor).resolves.toBe("");
    }
    await advanceUntil(() => fired, { timeoutMs: 3_000 });
    expect(send).toHaveBeenCalledTimes(queued ? 3 : 2);
  } finally {
    vi.useRealTimers();
    await facade.close();
    await pending;
    await successor;
  }
});

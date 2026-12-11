/** Claude can reuse a retired prompt ID after a fresh Enter (PRD §6.5, C-HOOK-24). */
import { afterEach, expect, test, vi } from "vitest";
import { unheardInputLimitMs } from "../../src/claude/session/guidance/ledger.ts";
import { claudeWorkingComposer } from "../fixtures/claude-working-composer.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { paintTurnEnd } from "./guidance-session-helpers.ts";
import { resetFakes } from "./helpers.ts";
import {
  captureClaudeScan,
  startPromptActivitySession,
  user,
} from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetFakes();
});
test("C-HOOK-24 only a fresh physical submission can reclaim a retired Claude prompt ID", async () => {
  const scan = captureClaudeScan();
  const { session, submit, hook, append } = await startPromptActivitySession();
  const stop = () => hook({ hook_event_name: "Stop", prompt_id: "reused" });
  try {
    await session.sendMessage("first");
    await submit("first", "reused");
    await stop();
    expect(session.status).toBe("ready");

    const beforeReplay = session.statusDecisions().length;
    await submit("first", "reused");
    append(user("reused", "first"));
    scan();
    expect(session.status).toBe("ready");
    expect(session.statusDecisions().slice(beforeReplay)).not.toContainEqual(
      expect.objectContaining({ evidence: "hook_turn_started" }),
    );
    await stop();
    expect(session.status).toBe("ready");

    await session.sendMessage("second");
    await submit("second", "reused");
    expect(session.statusDecisions().at(-1)).toMatchObject({
      evidence: "hook_turn_started",
      from: "running",
    });
    await stop();
    expect(session.status).toBe("ready");
  } finally {
    await session.kill();
  }
});

test("a delayed Stop cannot hold the successor that reclaimed its ID", async () => {
  const { session, submit, hook, pty } = await startPromptActivitySession();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  session.on("hook:Stop", async () => {
    entered.resolve();
    await release.promise;
    return undefined;
  });
  let stopping: Promise<unknown> | undefined;
  try {
    await session.sendMessage("first");
    await submit("first", "reused");
    stopping = hook({ hook_event_name: "Stop", prompt_id: "reused" });
    await entered.promise;
    await paintTurnEnd(session);
    expect(session.status).toBe("ready");

    await session.sendMessage("second");
    await submit("second", "reused");
    pty.emitData(nativeFrameOutput(claudeWorkingComposer("working-empty")));
    await session.terminal.settled();
    await session.sendGuidance("not heard yet");

    const beforeFakeTime = performance.now();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    release.resolve();
    await stopping;
    await vi.advanceTimersByTimeAsync(beforeFakeTime + unheardInputLimitMs + 1);
    expect(session.status).toBe("running");
    await hook({ hook_event_name: "Stop", prompt_id: "reused" });
    expect(session.status).toBe("ready");
  } finally {
    vi.useRealTimers();
    release.resolve();
    try {
      await stopping;
    } finally {
      await session.kill();
    }
  }
});

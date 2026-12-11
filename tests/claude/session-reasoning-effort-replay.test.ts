/** C-CLAUDE-20: launch with high effort, send a turn and deliver Claude’s recorded Stop. */
import { afterEach, expect, test, vi } from "vitest";
import { startClaude } from "../../src/index.ts";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { plainTurnRecord } from "../helpers/survey-record.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test("C-CLAUDE-20 a high-effort launch accepts a turn and delivers its native Stop", async () => {
  installFakes();
  const cwd = tempDir();
  const stop = vi.fn();
  const session = await startClaude({
    cwd,
    autotrust: true,
    reasoningEffort: "high",
    hooks: { Stop: stop },
  });
  try {
    const pty = ptys[0]!;
    expect(pty.options.args.join(" ")).toContain("--effort 'high'");
    const envelope = { session_id: "effort-turn", cwd };
    await pty.dispatchHook(session.elwoodSessionId, {
      ...plainTurnRecord("claude", "hook", "SessionStart"),
      ...envelope,
      transcript_path: undefined,
    });
    pty.emitData(claudeTty(claudeComposer));
    await session.terminal.settled();
    await session.waitForStatus((state) => state === "ready");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const sent = session.sendMessage("Reply exactly: OK. Do not use tools.");
    await vi.advanceTimersByTimeAsync(500);
    await sent;
    expect(pty.writes).toEqual(["\x1b[200~Reply exactly: OK. Do not use tools.\x1b[201~", "\r"]);
    const recorded = plainTurnRecord("claude", "hook", "Stop");
    await pty.dispatchHook(session.elwoodSessionId, {
      ...recorded,
      ...envelope,
      transcript_path: undefined,
      effort: { level: "high" },
    });
    expect(stop).toHaveBeenCalledOnce();
    expect(stop.mock.calls[0]?.[0]).toMatchObject({
      hook_event_name: "Stop",
      effort: { level: "high" },
    });
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

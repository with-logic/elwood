/** Replay physical Enter, forwarding failure and guidance on both adapters (C-HOOK-11/15). */
import assert from "node:assert/strict";
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { composerClearKeys } from "../../src/core/input/constants.ts";
import { startClaude, startCodex } from "../../src/index.ts";
import type { SubmissionIdentity } from "../../src/runtime/session/submission-ledger.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import { claudeWorkingComposer } from "../fixtures/claude-working-composer.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  claude.resetFakes();
  codex.resetFakes();
});

async function fixture(agent: "claude" | "codex") {
  const helper = agent === "claude" ? claude : codex;
  helper.installFakes();
  const cwd = helper.tempDir();
  const session = await (agent === "claude" ? startClaude : startCodex)({ cwd });
  assert(session instanceof ClaudeSessionImpl || session instanceof CodexSessionImpl);
  const pty = helper.ptys[0]!;
  const hook = (event: Record<string, unknown>) =>
    pty.dispatchHook(session.elwoodSessionId, { session_id: `${agent}-1`, cwd, ...event });
  const nativeId = (id: string) => (agent === "claude" ? { prompt_id: id } : { turn_id: id });
  const stop = (id: string) =>
    hook({ hook_event_name: "Stop", stop_hook_active: false, ...nativeId(id) });
  const echo = (prompt: string, id: string) =>
    hook({ hook_event_name: "UserPromptSubmit", prompt, ...nativeId(id) });
  return { helper, session, pty, hook, stop, echo };
}

test.each([
  "claude",
  "codex",
] as const)("C-HOOK-11 C-HOOK-15 %s records only actual first Enter writes", async (agent) => {
  const { helper, session, pty, hook, stop, echo } = await fixture(agent);
  try {
    await hook({ hook_event_name: "SessionStart", source: "startup" });
    vi.useFakeTimers();
    helper.showComposer(pty);
    const ledger = session.submissionLedger;
    const captureFence = () => session.stopCompletion.captureCallerWriteFence();
    let fence = captureFence();
    const writes: Array<{
      candidate: SubmissionIdentity | undefined;
      current: SubmissionIdentity | undefined;
      callerFenceCurrent: boolean;
    }> = [];
    const write = pty.write.bind(pty);
    vi.spyOn(pty, "write").mockImplementation((data) => {
      if (data === "\r") {
        writes.push({
          candidate: ledger.pendingEnter,
          current: ledger.current,
          callerFenceCurrent: fence(),
        });
      }
      write(data);
      if (data === composerClearKeys) {
        pty.emitData("\u001b[2J\u001b[H");
        helper.showComposer(pty);
      }
    });

    const idle = stop("before-first");
    await vi.advanceTimersByTimeAsync(200);
    await idle;
    expect(session.status).toBe("ready");
    const first = session.sendGuidance("first");
    await vi.advanceTimersByTimeAsync(120);
    expect(ledger.current).toBeUndefined();
    expect(ledger.pendingEnter).toBeUndefined();
    await vi.advanceTimersByTimeAsync(80);
    expect(writes).toHaveLength(1);
    await first;
    const firstIdentity = ledger.current;
    expect(firstIdentity).toBeDefined();
    expect(writes[0]?.candidate).toBe(firstIdentity);
    expect(writes[0]?.current).toBeUndefined();
    expect(writes[0]?.callerFenceCurrent).toBe(true);
    expect(ledger.pendingEnter).toBeUndefined();
    expect(fence()).toBe(false);

    fence = captureFence();
    pty.failOnWrite = "\r";
    const failed = expect(session.sendPrompt("failed")).rejects.toThrow("terminal disposed");
    await vi.advanceTimersByTimeAsync(200);
    expect(writes).toHaveLength(2);
    await failed;
    expect(writes[1]?.candidate).toBeDefined();
    expect(writes[1]?.candidate).not.toBe(firstIdentity);
    expect(ledger.pendingEnter).toBeUndefined();
    expect(ledger.current).toBe(firstIdentity);
    expect(fence()).toBe(true);
    pty.failOnWrite = undefined;

    const stopped = stop("first-turn");
    await vi.advanceTimersByTimeAsync(200);
    await stopped;
    expect(session.status).toBe("ready");

    const second = session.sendPrompt("second");
    await vi.advanceTimersByTimeAsync(200);
    expect(writes).toHaveLength(3);
    await second;
    const secondIdentity = ledger.current;
    expect(secondIdentity).toBe(writes[2]?.candidate);
    expect(secondIdentity).not.toBe(firstIdentity);
    expect(session.status).toBe("running");

    const accepted = echo("second", "second-turn");
    if (agent === "claude") pty.emitData(nativeFrameOutput(claudeWorkingComposer("working-empty")));
    await vi.advanceTimersByTimeAsync(0);
    await accepted;
    fence = captureFence();
    const guidance = session.sendGuidance("keep going");
    await vi.advanceTimersByTimeAsync(200);
    expect(writes).toHaveLength(4);
    await guidance;
    expect(writes[3]).toEqual({
      candidate: undefined,
      current: secondIdentity,
      callerFenceCurrent: true,
    });
    expect(ledger.current).toBe(secondIdentity);
    expect(fence()).toBe(false);
    expect(pty.writes.filter((data) => data === "\r")).toHaveLength(3);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test.each([
  "claude",
  "codex",
] as const)("C-HOOK-11 C-HOOK-15 %s Stop before guidance Enter gives the new prompt an identity", async (agent) => {
  const { helper, session, pty, stop, echo } = await fixture(agent);
  try {
    vi.useFakeTimers();
    helper.showComposer(pty);
    const idle = stop("startup");
    await vi.advanceTimersByTimeAsync(200);
    await idle;
    expect(session.status).toBe("ready");

    const first = session.sendPrompt("first");
    await vi.advanceTimersByTimeAsync(200);
    await first;
    const echoed = echo("first", "first-turn");
    await vi.advanceTimersByTimeAsync(0);
    await echoed;
    const ledger = session.submissionLedger;
    const firstIdentity = ledger.current;
    const fence = session.stopCompletion.captureCallerWriteFence();
    const guidance = session.sendGuidance("staged while running");
    void guidance.catch(() => {});
    await vi.advanceTimersByTimeAsync(50);
    expect(pty.writes).toContain("\u001b[200~staged while running\u001b[201~");
    expect(ledger.pendingEnter).toBeUndefined();
    expect(fence()).toBe(true);

    const ended = stop("first-turn");
    await vi.advanceTimersByTimeAsync(0);
    await ended;
    expect(session.status).toBe("ready");
    expect(pty.writes.filter((data) => data === "\r")).toHaveLength(1);
    const write = pty.write.bind(pty);
    const entered = vi.fn((_identity: SubmissionIdentity | undefined) => {});
    vi.spyOn(pty, "write").mockImplementation((data) => {
      if (data === "\r") entered(ledger.pendingEnter);
      write(data);
    });
    await vi.advanceTimersByTimeAsync(150);
    await guidance;
    expect(ledger.current).toBeDefined();
    expect(ledger.current).not.toBe(firstIdentity);
    expect(entered).toHaveBeenCalledExactlyOnceWith(ledger.current);
    expect(ledger.pendingEnter).toBeUndefined();
    expect(fence()).toBe(false);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

/** Mid-turn permission hooks and their transcript completions on the live adapter API (C-ATTN-01/02). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { type ElwoodAgentSession, startClaude, startCodex } from "../../src/index.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";

const capturedClaudeDialog = readNativeInputFrame(
  new URL("../fixtures/claude-2.1.310/permission-declined/dialog.json", import.meta.url),
);
const surveys = [
  ["claude", "claude-2.1.341/signals/permission.code-mode-off.jsonl"],
  ["claude", "claude-2.1.341/signals/permission.code-mode-on.jsonl"],
  ["codex", "codex-0.175.0/signals/approval.jsonl"],
] as const;

type Agent = "claude" | "codex";
type Signal = { source: string; name: string; detail: Record<string, unknown> };

function permissionSignals(survey: string) {
  const rows: Signal[] = readFileSync(new URL(`../fixtures/${survey}`, import.meta.url), "utf8")
    .trimEnd()
    .split("\n")
    .map((s) => JSON.parse(s));
  const hooks = rows.filter(({ source }) => source === "hook");
  const permit = hooks.findIndex(({ name }) => name === "PermissionRequest");
  const completion = rows
    .slice(rows.indexOf(hooks[permit]!) + 1)
    .find(
      ({ source, name, detail }) =>
        source === "log" &&
        ((name === "user" && detail["toolDenialBeforeRun"] === true) ||
          name === "event_msg/item_completed"),
    );
  return {
    hooks: hooks.slice(0, permit),
    request: hooks[permit]!.detail,
    completion: completion!.detail,
  };
}

afterEach(() => {
  vi.useRealTimers();
  codex.resetFakes();
  claude.resetFakes();
});

async function replay(agent: Agent, survey: string, decision?: "allow" | "deny") {
  const helper = agent === "claude" ? claude : codex;
  helper.installFakes();
  const cwd = helper.tempDir();
  const transcriptPath = join(cwd, "session.jsonl");
  writeFileSync(transcriptPath, "");
  const session: ElwoodAgentSession = await (agent === "claude" ? startClaude : startCodex)({
    cwd,
    initialSize: agent === "claude" ? capturedClaudeDialog : { cols: 100, rows: 30 },
    hooks: {
      PermissionRequest: () => (decision === undefined ? undefined : { behavior: decision }),
    },
  });
  const pty = helper.ptys[0]!;
  const attention: { source: string; label: string }[] = [];
  session.on("activity", ({ kind, label, source }) => {
    if (kind === "attention") attention.push({ source, label });
  });
  vi.useFakeTimers();
  const dispatch = (hook: Record<string, unknown>) =>
    pty.dispatchHook(session.elwoodSessionId, { ...hook, cwd, transcript_path: transcriptPath });
  const signals = permissionSignals(survey);
  try {
    for (const hook of signals.hooks) {
      if (hook.name === "UserPromptSubmit") {
        helper.showComposer(pty);
        await vi.advanceTimersByTimeAsync(10);
        await session.terminal.settled();
        const first = session.sendPrompt(String(hook.detail["prompt"]));
        await vi.advanceTimersByTimeAsync(500);
        await first;
        // The submit's echo can leave an idle frame behind. Paint the busy turn before its tool hook.
        pty.emitData(
          "\u001b[2J\u001b[H" +
            (agent === "claude"
              ? "esc to interrupt\r\n❯ "
              : "• Working (3s • esc to interrupt)\r\n› "),
        );
        await vi.advanceTimersByTimeAsync(10);
        await session.terminal.settled();
      }
      const reply = await dispatch(hook.detail);
      if (reply.exitCode !== 0)
        throw new Error(`Fixture hook ${hook.name} failed: ${reply.stderr}`);
    }
    const request = () => dispatch(signals.request);
    return { session, pty, attention, request, transcriptPath, completion: signals.completion };
  } catch (error) {
    vi.useRealTimers();
    await session.teardown();
    throw error;
  }
}

test.each(
  surveys,
)("C-ATTN-01 %s publishes a hook-backed permission before the screen (%s)", async (agent, survey) => {
  const { session, pty, attention, request } = await replay(agent, survey);
  try {
    const label = agent === "claude" ? "claude-permission-dialog" : "codex-approval-dialog";
    expect(session.status).toBe("running");
    expect(attention).toEqual([]);
    expect((await request()).exitCode).toBe(0);
    expect(session.status).toBe("blocked");
    expect(attention).toEqual([{ source: "hook", label }]);
    const writes = [...pty.writes];
    const queued = session.sendMessage("after the decision");
    void queued.catch(() => undefined);
    const nativeFrame =
      agent === "claude" ? nativeFrameOutput(capturedClaudeDialog) : codexCommandApprovalRender;
    pty.emitData(nativeFrame);
    await vi.advanceTimersByTimeAsync(500);
    await session.terminal.settled();
    expect(session.status).toBe("blocked");
    expect(attention).toEqual([{ source: "hook", label }]);
    expect(pty.writes).toEqual(writes);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test.each(
  surveys,
)("C-ATTN-02 %s releases the hidden permission on its captured tool result (%s)", async (agent, survey) => {
  const { session, transcriptPath, completion, request } = await replay(agent, survey);
  try {
    expect((await request()).exitCode).toBe(0);
    expect(session.status).toBe("blocked");
    const unrelated =
      agent === "claude"
        ? { ...completion, sessionId: "other", session_id: "other" }
        : {
            ...completion,
            payload: { ...(completion["payload"] as Record<string, unknown>), thread_id: "other" },
          };
    appendFileSync(
      transcriptPath,
      `${JSON.stringify({ ...unrelated, timestamp: new Date().toISOString() })}\n`,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(session.status).toBe("blocked");
    appendFileSync(
      transcriptPath,
      `${JSON.stringify({ ...completion, timestamp: new Date().toISOString() })}\n`,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(session.status).toBe("running");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test.each([
  ["claude", surveys[0][1], "allow"],
  ["claude", surveys[0][1], "deny"],
  ["codex", surveys[2][1], "allow"],
  ["codex", surveys[2][1], "deny"],
] as const)("C-ATTN-01 %s leaves a caller-decided permission running (%s, %s)", async (agent, survey, decision) => {
  const { session, request, attention } = await replay(agent, survey, decision);
  try {
    expect(JSON.parse((await request()).stdout).hookSpecificOutput.decision.behavior).toBe(
      decision,
    );
    expect(session.status).toBe("running");
    expect(attention).toEqual([]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

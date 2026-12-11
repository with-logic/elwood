/** Public start → turn → stop → resume → teardown, using native hooks from the resume surveys. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { resumeClaude, resumeCodex, startClaude, startCodex } from "../../src/index.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import { type E2eSession, eventSource } from "../e2e/session-events.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { resetAdapters } from "../fixtures/owned-turn/session.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { surveyTurn } from "../helpers/survey-turn.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});

test.each([
  ["claude", "claude-2.1.341/signals/resume.code-mode-off"],
  ["claude", "claude-2.1.341/signals/resume.code-mode-on"],
  ["codex", "codex-0.175.0/signals/resume"],
] as const)("C-E2E-02/03 public session lifecycle using %s (%s)", async (agent, fixture) => {
  const helper = agent === "claude" ? claude : codex;
  helper.installFakes({ version: agent === "claude" ? "2.1.345" : "0.175.0" });
  const row = surveyTurn(fixture);
  const cwd = helper.tempDir();
  const stateDir = join(helper.tempDir(), "state");
  const callbacks: string[] = [];
  const onHook = (event: { hook_event_name: string }): undefined => {
    callbacks.push(event.hook_event_name);
  };
  const common = {
    cwd,
    stateDir,
    initialSize: { cols: 100, rows: 30 },
    autotrust: true,
    hooks: { SessionStart: onHook, UserPromptSubmit: onHook, Stop: onHook },
  };
  const claudeOptions = {
    ...common,
    permissionMode: "bypassPermissions" as const,
    env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: fixture.endsWith("-on") ? "1" : "0" },
  };
  const codexOptions = {
    ...common,
    sandbox: "workspace-write" as const,
    approvalPolicy: "never" as const,
  };
  const first =
    agent === "claude" ? await startClaude(claudeOptions) : await startCodex(codexOptions);
  let active: E2eSession = first;
  const elwoodSessionId = first.elwoodSessionId;
  const dir = join(stateDir, "sessions", elwoodSessionId);
  try {
    for (const i of [0, 1]) {
      const pty = helper.ptys[i]!;
      expect(active.elwoodSessionId).toBe(elwoodSessionId);
      expect(elwoodSessionId).toBeTruthy();
      expect(active.cwd).toBe(cwd);
      const hook = async (name: string, extra = {}) => {
        const result = await pty.dispatchHook(
          elwoodSessionId,
          {
            ...row("hook", name, i),
            cwd,
            transcript_path: join(cwd, "session.jsonl"),
            ...extra,
          },
          stateDir,
        );
        expect(result.exitCode).toBe(0);
      };
      vi.useFakeTimers();
      const received: string[] = [];
      const activities: string[] = [];
      eventSource(active).on("terminal:data", ({ data }) => received.push(data));
      eventSource(active).on("activity", ({ kind }) => activities.push(kind));
      if (i === 1) {
        await active.sendKeys("\x1b");
        expect(pty.writes).toContain("\x1b");
      }
      const frame =
        agent === "claude"
          ? `\x1b[2J\x1b[H${claudeTty(capturedFrame("claude-2.1.341/model-picker/after-session-effort").trimEnd())}`
          : emptyComposer("codex");
      pty.emitData(frame);
      await vi.advanceTimersByTimeAsync(500);
      expect(received).toContain(frame);
      if (i === 0 && agent === "claude") {
        const size = { cols: 101, rows: 31 };
        await active.resize(size);
        expect(active.terminal.size).toEqual(size);
        expect(pty.size).toEqual(size);
      }
      // Codex's native start hook is lazy and arrives with the prompt, even on resume.
      if (agent === "claude") {
        await hook("SessionStart");
        pty.emitData(frame);
        await vi.advanceTimersByTimeAsync(500);
      }
      const prompt = i === 0 ? "Reply OK." : "Reply AGAIN.";
      const sent =
        i === 0 && agent === "codex" ? active.sendPrompt(prompt) : active.sendMessage(prompt);
      void sent.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(11_000);
      expect(pty.writes).toContain(`\x1b[200~${prompt}\x1b[201~`);
      expect(pty.writes).toContain("\r");
      await sent;
      if (agent === "codex") await hook("SessionStart");
      await hook("UserPromptSubmit", { prompt });
      await hook("Stop", { last_assistant_message: i === 0 ? "OK" : "AGAIN" });
      expect(activities).toContain("user_message");
      expect(callbacks.splice(0)).toEqual(["SessionStart", "UserPromptSubmit", "Stop"]);
      vi.useRealTimers();
      if (i === 0) {
        await first.stop();
        expect(first.status).toBe("stopped");
        expect(existsSync(join(dir, "session.json"))).toBe(true);
        active =
          agent === "claude"
            ? await resumeClaude({ ...claudeOptions, elwoodSessionId })
            : await resumeCodex({ ...codexOptions, elwoodSessionId });
      }
    }
    await active.teardown();
    expect(active.status).toBe("torn_down");
    expect(existsSync(dir)).toBe(false);
  } finally {
    vi.useRealTimers();
    await active.teardown();
  }
});

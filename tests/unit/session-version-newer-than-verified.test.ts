/**
 * A Claude or Codex start or resume on a CLI newer than its newest verified version emits one
 * `agent_version_newer_than_verified` warning, carrying both versions as fields, and its `warning`
 * activity, after the session is returned and with no attention (PRD §9.2, §5.7, C-LIFE-15,
 * C-API-14). One at or below that version emits none, and `strictVersionCheck` changes nothing.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ElwoodAgentSession } from "../../src/core/agent-session.ts";
import {
  type AgentVersionNewerThanVerifiedWarning,
  setNewestVerifiedVersionForTests,
} from "../../src/core/warnings/version.ts";
import type { ElwoodActivityEvent, ElwoodWarningEvent } from "../../src/index.ts";
import { resumeClaude, resumeCodex, startClaude, startCodex } from "../../src/index.ts";
import * as startup from "../../src/runtime/startup/index.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import { resumeVersionWarnings } from "../e2e/canary/version-warnings.ts";
import { claudeComposer, claudeTty, codexComposer, codexTty } from "../fixtures/trust-composer.ts";
import { paintSettled } from "../helpers/paint-settled.ts";
import { personaHooks } from "../helpers/persona-hooks.ts";

beforeEach(() => {
  vi.useFakeTimers();
  // The fake adapters configure a 25 ms usability check. Advance it only once its timer exists.
  const check = startup.assertStartupUsable;
  vi.spyOn(startup, "assertStartupUsable").mockImplementation(async (input) => {
    const checked = check(input);
    await vi.advanceTimersByTimeAsync(25);
    await checked;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  claude.resetFakes();
  codex.resetFakes();
});

/** What a session reports from the moment it is returned. */
function observe(session: ElwoodAgentSession) {
  const warnings: ElwoodWarningEvent[] = [];
  const activities: ElwoodActivityEvent[] = [];
  session.on("warning", (event) => warnings.push(event));
  session.on("activity", (event) => activities.push(event));
  return {
    warnings,
    async newerThanVerifiedWarnings() {
      await vi.advanceTimersByTimeAsync(0);
      return warnings.filter(({ code }) => code === "agent_version_newer_than_verified");
    },
    activities,
  };
}

const adapters = [
  {
    agent: "claude",
    helper: claude,
    installed: "2.1.345",
    start: (cwd: string, strictVersionCheck = false) => startClaude({ cwd, strictVersionCheck }),
    resume: (cwd: string, elwoodSessionId: string) => resumeClaude({ cwd, elwoodSessionId }),
    idle: claudeTty(claudeComposer),
  },
  {
    agent: "codex",
    helper: codex,
    installed: "0.175.0",
    start: (cwd: string, strictVersionCheck = false) => startCodex({ cwd, strictVersionCheck }),
    resume: (cwd: string, elwoodSessionId: string) => resumeCodex({ cwd, elwoodSessionId }),
    idle: codexTty(codexComposer),
  },
] as const;

describe.each(adapters)("C-LIFE-15 $agent", ({ agent, helper, installed, start, resume, idle }) => {
  test("C-E2E-54 only the newer session warns through ready, once on start and resume", async () => {
    async function startup(session: ElwoodAgentSession) {
      const pty = helper.ptys.at(-1)!;
      for (const row of personaHooks(agent, session.cwd)) {
        if (row["hook_event_name"] === "UserPromptSubmit") break;
        if (agent === "codex") {
          writeFileSync(
            join(session.cwd, "transcript.jsonl"),
            codex.rolloutHeader(String(row["session_id"])),
          );
        }
        expect((await pty.dispatchHook(session.elwoodSessionId, row)).exitCode).toBe(0);
      }
      await paintReady(session);
    }

    async function paintReady(session: ElwoodAgentSession) {
      await paintSettled(helper.ptys.at(-1)!, session, idle);
      expect(session.status).toBe("ready");
    }

    helper.installFakes({ version: installed });
    setNewestVerifiedVersionForTests(agent, installed);
    const verified = await start(helper.tempDir());
    const quiet = observe(verified);
    await startup(verified);
    expect(await quiet.newerThanVerifiedWarnings()).toEqual([]);
    setNewestVerifiedVersionForTests(agent, "0.0.1");
    const cwd = helper.tempDir();
    const first = await start(cwd);
    const started = observe(first);
    const expected = {
      elwoodSessionId: first.elwoodSessionId,
      agent,
      source: "lifecycle",
      code: "agent_version_newer_than_verified",
      severity: "warning",
      message: `${agent === "claude" ? "Claude Code" : "Codex CLI"} ${installed} is newer than 0.0.1, the newest version Elwood was verified on.`,
      installedVersion: installed,
      newestVerifiedVersion: "0.0.1",
      raw: installed,
    } satisfies AgentVersionNewerThanVerifiedWarning;
    expect(started.warnings).toEqual([]);
    expect(await started.newerThanVerifiedWarnings()).toEqual([expected]);
    expect(started.activities).toEqual([
      expect.objectContaining({ kind: "warning", label: "agent_version_newer_than_verified" }),
    ]);
    await startup(first);
    expect(started.warnings).toEqual([expected]);
    expect(quiet.warnings).toEqual([]);
    await verified.stop();
    if (agent === "claude") {
      // Claude records its resume id on the first unblocked submit.
      const submit = personaHooks(agent, cwd).find(
        (row) => row["hook_event_name"] === "UserPromptSubmit",
      )!;
      await helper.ptys
        .at(-1)!
        .dispatchHook(first.elwoodSessionId, { ...submit, prompt: "existing conversation" });
    }
    await first.stop();

    const resumed = await resume(cwd, first.elwoodSessionId);
    const again = observe(resumed);
    expect(await again.newerThanVerifiedWarnings()).toEqual([
      { ...expected, elwoodSessionId: resumed.elwoodSessionId },
    ]);
    expect(again.activities).toEqual([
      expect.objectContaining({ kind: "warning", label: "agent_version_newer_than_verified" }),
    ]);
    // The resumed session still becomes ready on its idle composer.
    await paintReady(resumed);
    expect(again.warnings).toEqual([{ ...expected, elwoodSessionId: resumed.elwoodSessionId }]);
    await resumed.stop();
  });

  test("C-E2E-54 the native resume canary checks both launches against the installer’s version", async () => {
    helper.installFakes({ version: installed });
    const canary = resumeVersionWarnings(agent, installed);
    const cwd = helper.tempDir();
    const first = await start(cwd);
    canary.observe(first);
    const id = first.elwoodSessionId;
    try {
      await vi.advanceTimersByTimeAsync(0);
      const event = agent === "claude" ? "UserPromptSubmit" : "SessionStart";
      const row = personaHooks(agent, cwd).find((hook) => hook["hook_event_name"] === event)!;
      if (agent === "codex")
        writeFileSync(
          join(cwd, "transcript.jsonl"),
          codex.rolloutHeader(String(row["session_id"])),
        );
      expect((await helper.ptys[0]!.dispatchHook(id, row)).exitCode).toBe(0);
      await first.stop();
      const resumed = await resume(cwd, id);
      try {
        canary.observe(resumed);
        expect(() => canary.verify()).toThrow("resume must emit the installed version once");
        await vi.advanceTimersByTimeAsync(0);
        canary.verify();
      } finally {
        await resumed.teardown();
      }
    } finally {
      canary.restore();
      await first.teardown();
    }
  });

  test("a strict start on a newer version starts as usual and warns once", async () => {
    helper.installFakes({ version: installed });
    setNewestVerifiedVersionForTests(agent, "0.0.1");
    const session = await start(helper.tempDir(), true);
    const seen = observe(session);
    expect(await seen.newerThanVerifiedWarnings()).toEqual([
      expect.objectContaining({ installedVersion: installed, newestVerifiedVersion: "0.0.1" }),
    ]);
    await session.stop();
  });
});

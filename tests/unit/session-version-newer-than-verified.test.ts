/**
 * A Claude or Codex start or resume on a CLI newer than its newest verified version emits one
 * `agent_version_newer_than_verified` warning, carrying both versions as fields, and its `warning`
 * activity, after the session is returned and with no attention (PRD §9.2, §5.7, C-LIFE-15,
 * C-API-14). One at or below that version emits none, and `strictVersionCheck` changes nothing.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { ElwoodAgentSession } from "../../src/core/agent-session.ts";
import {
  type AgentVersionNewerThanVerifiedWarning,
  setNewestVerifiedVersionForTests,
} from "../../src/core/warnings/version.ts";
import type { ElwoodActivityEvent, ElwoodWarningEvent } from "../../src/index.ts";
import { resumeClaude, resumeCodex, startClaude, startCodex } from "../../src/index.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import { claudeComposer, claudeTty, codexComposer, codexTty } from "../fixtures/trust-composer.ts";
import { personaHooks } from "../helpers/persona-hooks.ts";

afterEach(() => {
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
    /**
     * The `agent_version_newer_than_verified` warnings, once startup warnings are delivered. The
     * startup gate flushes them on a zero-delay timer it set before the start resolved, and Node
     * runs timers of one delay in the order they were set, so a later one runs after that flush.
     */
    async newerThanVerifiedWarnings() {
      await new Promise((resolve) => setTimeout(resolve, 0));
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
      helper.ptys.at(-1)!.emitData(`\u001b[2J\u001b[H${idle}`);
      await session.terminal.settled();
      await expect.poll(() => session.status).toBe("ready");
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

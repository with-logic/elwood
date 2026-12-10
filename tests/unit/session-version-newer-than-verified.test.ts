/**
 * A Claude or Codex start or resume on a CLI newer than its newest verified version emits one
 * `agent_version_newer_than_verified` warning, carrying both versions as fields, and its `warning`
 * activity, after the session is returned and with no attention (PRD §9.2, §5.7, C-LIFE-15,
 * C-API-14). One at or below that version emits none, and `strictVersionCheck` changes nothing.
 */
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
    installed: "2.1.144",
    start: (cwd: string, strictVersionCheck = false) => startClaude({ cwd, strictVersionCheck }),
    resume: (cwd: string, elwoodSessionId: string) => resumeClaude({ cwd, elwoodSessionId }),
    idle: claudeTty(claudeComposer),
    ready: (session: ElwoodAgentSession, cwd: string) =>
      claude.ptys[0]!.dispatchHook(session.elwoodSessionId, {
        hook_event_name: "UserPromptSubmit",
        session_id: "claude-version",
        cwd,
        prompt: "existing conversation",
        model: "fixture",
      }),
  },
  {
    agent: "codex",
    helper: codex,
    installed: "0.132.0",
    start: (cwd: string, strictVersionCheck = false) => startCodex({ cwd, strictVersionCheck }),
    resume: (cwd: string, elwoodSessionId: string) => resumeCodex({ cwd, elwoodSessionId }),
    idle: codexTty(codexComposer),
    ready: (session: ElwoodAgentSession, cwd: string) =>
      codex.becomeReady(session.elwoodSessionId, cwd),
  },
] as const;

describe.each(adapters)("C-LIFE-15 $agent", ({
  agent,
  helper,
  installed,
  start,
  resume,
  ready,
  idle,
}) => {
  test("a start and a resume on a newer version each warn once, with both versions", async () => {
    helper.installFakes();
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
      installedVersion: installed,
      newestVerifiedVersion: "0.0.1",
      raw: installed,
    } satisfies Omit<AgentVersionNewerThanVerifiedWarning, "message">;
    expect(await started.newerThanVerifiedWarnings()).toEqual([expect.objectContaining(expected)]);
    expect(started.activities).toEqual([
      expect.objectContaining({ kind: "warning", label: "agent_version_newer_than_verified" }),
    ]);
    await ready(first, cwd);
    await first.stop();

    const resumed = await resume(cwd, first.elwoodSessionId);
    const again = observe(resumed);
    expect(await again.newerThanVerifiedWarnings()).toEqual([
      expect.objectContaining({ ...expected, elwoodSessionId: resumed.elwoodSessionId }),
    ]);
    expect(again.activities).toEqual([
      expect.objectContaining({ kind: "warning", label: "agent_version_newer_than_verified" }),
    ]);
    // The resumed session still becomes ready on its idle composer.
    helper.ptys.at(-1)!.emitData(`\u001b[2J\u001b[H${idle}`);
    await resumed.terminal.settled();
    await expect.poll(() => resumed.status).toBe("ready");
    await resumed.stop();
  });

  test("a version at the newest verified one warns about nothing", async () => {
    helper.installFakes();
    setNewestVerifiedVersionForTests(agent, installed);
    const session = await start(helper.tempDir());
    const seen = observe(session);
    expect(await seen.newerThanVerifiedWarnings()).toEqual([]);
    expect(seen.warnings).toEqual([]);
    await session.stop();
  });

  test("a strict start on a newer version starts as usual and warns once", async () => {
    helper.installFakes();
    setNewestVerifiedVersionForTests(agent, "0.0.1");
    const session = await start(helper.tempDir(), true);
    const seen = observe(session);
    expect(await seen.newerThanVerifiedWarnings()).toEqual([
      expect.objectContaining({ installedVersion: installed, newestVerifiedVersion: "0.0.1" }),
    ]);
    await session.stop();
  });
});

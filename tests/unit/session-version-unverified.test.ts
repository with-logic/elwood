/**
 * A Claude or Codex start or resume on a CLI newer than its newest verified version emits one
 * `agent_version_unverified` warning, carrying both versions as fields, and its `warning`
 * activity, after the session is returned and with no attention (PRD §9.2, §5.7, C-LIFE-15,
 * C-API-14). One at or below that version emits none.
 */
import { afterEach, describe, expect, test } from "vitest";
import type { ElwoodAgentSession } from "../../src/core/agent-session.ts";
import { setNewestVerifiedVersionForTests } from "../../src/core/warnings/version.ts";
import type { ElwoodActivityEvent, ElwoodWarningEvent } from "../../src/index.ts";
import { resumeClaude, resumeCodex, startClaude, startCodex } from "../../src/index.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";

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
    /** The version warnings, once the deferred startup warnings have been delivered. */
    async versionWarnings() {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return warnings.filter(({ code }) => code === "agent_version_unverified");
    },
    activities,
  };
}

const adapters = [
  {
    agent: "claude",
    helper: claude,
    installed: "2.1.144",
    start: (cwd: string) => startClaude({ cwd }),
    resume: (cwd: string, elwoodSessionId: string) => resumeClaude({ cwd, elwoodSessionId }),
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
    start: (cwd: string) => startCodex({ cwd }),
    resume: (cwd: string, elwoodSessionId: string) => resumeCodex({ cwd, elwoodSessionId }),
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
}) => {
  test("a start and a resume on an unverified version each warn once, with both versions", async () => {
    helper.installFakes();
    setNewestVerifiedVersionForTests(agent, "0.0.1");
    const cwd = helper.tempDir();
    const first = await start(cwd);
    const started = observe(first);
    const expected = {
      elwoodSessionId: first.elwoodSessionId,
      agent,
      source: "lifecycle",
      code: "agent_version_unverified",
      severity: "warning",
      installedVersion: installed,
      newestVerifiedVersion: "0.0.1",
      raw: installed,
    };
    expect(await started.versionWarnings()).toEqual([expect.objectContaining(expected)]);
    expect(started.activities).toEqual([
      expect.objectContaining({ kind: "warning", label: "agent_version_unverified" }),
    ]);
    await ready(first, cwd);
    await first.stop();

    const resumed = await resume(cwd, first.elwoodSessionId);
    const again = observe(resumed);
    expect(await again.versionWarnings()).toEqual([
      expect.objectContaining({ ...expected, elwoodSessionId: resumed.elwoodSessionId }),
    ]);
    expect(again.activities.filter(({ kind }) => kind === "attention")).toEqual([]);
    await resumed.stop();
  });

  test("a version at the newest verified one warns about nothing", async () => {
    helper.installFakes();
    setNewestVerifiedVersionForTests(agent, installed);
    const session = await start(helper.tempDir());
    const seen = observe(session);
    expect(await seen.versionWarnings()).toEqual([]);
    expect(seen.warnings).toEqual([]);
    await session.stop();
  });
});

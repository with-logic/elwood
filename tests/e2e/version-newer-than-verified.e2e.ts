/**
 * Real Claude and Codex sessions warn about an installed CLI newer than its newest verified
 * version (PRD §9.2, C-LIFE-15). With the newest verified version set to the installed one, a
 * start emits no `agent_version_newer_than_verified` warning before `ready`; with it set below by
 * a test seam, the start emits exactly one, naming the version the CLI's own `--version` prints
 * and the seam's value, and still reaches `ready`. Implements C-E2E-54.
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { ElwoodAgentSession } from "../../src/core/agent-session.ts";
import { parseVersion } from "../../src/core/versions.ts";
import {
  type AgentVersionNewerThanVerifiedWarning,
  resetNewestVerifiedVersionsForTests,
  setNewestVerifiedVersionForTests,
} from "../../src/core/warnings/version.ts";
import type { ClaudeSessionApi, CodexSessionApi } from "../../src/index.ts";
import { startClaude } from "../../src/index.ts";
import { runProbe } from "../../src/runtime/probe/index.ts";
import { probeShellCommand, userShell } from "../../src/runtime/shell.ts";
import { pathSkipReason } from "./availability.ts";
import { startReadyCodex } from "./codex-ready.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import {
  cleanup,
  codexAuthMissing,
  makeProject,
  sandboxedCodexHome,
  skipIf,
  waitFor,
} from "./helpers.ts";

/** From launch to Claude's ready composer, as elsewhere in the suite. */
const claudeReadyMs = 120_000;
const belowEveryRelease = "0.0.1";

/**
 * The version `agent`'s own `--version` prints, run through the login shell a session launches
 * it from: a direct run of the program this process's `PATH` finds can resolve another release.
 */
async function installedVersion(agent: "claude" | "codex", cwd: string): Promise<string> {
  const probe = probeShellCommand(`${agent} --version`, agent);
  const { status, error, stdout, stderr } = await runProbe(userShell(), probe, { cwd });
  if (status !== 0 || error !== undefined)
    throw new Error(
      `${agent} --version failed (status ${status}, ${error?.code ?? "no error"}): ${stderr.slice(0, 500)}`,
    );
  const version = parseVersion(stdout);
  if (version === null) throw new Error(`${agent} --version names no version`);
  return version;
}

/** The session's `agent_version_newer_than_verified` warnings up to `ready`, which `start` awaits. */
async function newerThanVerifiedWarningsUntilReady(
  start: (onStarted: (session: ElwoodAgentSession) => void) => Promise<unknown>,
): Promise<readonly AgentVersionNewerThanVerifiedWarning[]> {
  const warnings: AgentVersionNewerThanVerifiedWarning[] = [];
  await start((session) => {
    session.on("warning", (event) => {
      if (event.code === "agent_version_newer_than_verified") warnings.push(event);
    });
  });
  return warnings;
}

test("C-E2E-54 Claude warns once about a version newer than its newest verified one", {
  skip: skipIf(pathSkipReason("claude")),
  timeout: 2 * claudeReadyMs + 60_000,
}, async () => {
  const installed = await installedVersion("claude", makeProject("claude").cwd);
  const sessions: ClaudeSessionApi[] = [];
  const startReady = async (onStarted: (session: ElwoodAgentSession) => void) => {
    const project = makeProject("claude");
    const session = await startClaude({
      cwd: project.cwd,
      stateDir: project.stateDir,
      autotrust: true,
    });
    sessions.push(session);
    onStarted(session);
    await waitFor(() => (session.status === "ready" ? true : undefined), "ready", claudeReadyMs);
  };
  try {
    setNewestVerifiedVersionForTests("claude", installed);
    assert.deepEqual(await newerThanVerifiedWarningsUntilReady(startReady), []);
    setNewestVerifiedVersionForTests("claude", belowEveryRelease);
    assert.deepEqual(await newerThanVerifiedWarningsUntilReady(startReady), [
      expectedWarning(sessions[1]!.elwoodSessionId, "claude", installed),
    ]);
  } finally {
    resetNewestVerifiedVersionsForTests();
    for (const session of sessions) await cleanup(session);
  }
});

test("C-E2E-54 Codex warns once about a version newer than its newest verified one", {
  skip: skipIf(pathSkipReason("codex"), codexAuthMissing()),
  timeout: 240_000,
}, async () => {
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(project, 'model_reasoning_effort = "medium"\n');
  const launches = codexLaunches();
  const sessions: CodexSessionApi[] = [];
  const startReady = (onStarted: (session: ElwoodAgentSession) => void) =>
    startReadyCodex(project, {
      launches,
      onStarted: (session) => {
        sessions.push(session);
        onStarted(session);
      },
    }).then((session) => session.stop());
  try {
    await runCodexTest({ sessions: () => sessions, sandbox, launches }, async () => {
      const installed = await installedVersion("codex", project.cwd);
      setNewestVerifiedVersionForTests("codex", installed);
      assert.deepEqual(await newerThanVerifiedWarningsUntilReady(startReady), []);
      setNewestVerifiedVersionForTests("codex", belowEveryRelease);
      assert.deepEqual(await newerThanVerifiedWarningsUntilReady(startReady), [
        expectedWarning(sessions[1]!.elwoodSessionId, "codex", installed),
      ]);
    });
  } finally {
    resetNewestVerifiedVersionsForTests();
  }
});

/** The one warning a start on `installed` emits with the newest verified version below it. */
function expectedWarning(
  elwoodSessionId: string,
  agent: "claude" | "codex",
  installed: string,
): AgentVersionNewerThanVerifiedWarning {
  const name = agent === "claude" ? "Claude Code" : "Codex CLI";
  return {
    elwoodSessionId,
    agent,
    source: "lifecycle",
    code: "agent_version_newer_than_verified",
    severity: "warning",
    message: `${name} ${installed} is newer than ${belowEveryRelease}, the newest version Elwood was verified on.`,
    installedVersion: installed,
    newestVerifiedVersion: belowEveryRelease,
    raw: installed,
  };
}

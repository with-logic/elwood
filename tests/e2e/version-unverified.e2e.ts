/**
 * Real Claude and Codex sessions warn about an installed CLI newer than its newest verified
 * version (PRD §9.2, C-LIFE-15). With the newest verified version set to the installed one, a
 * start emits no `agent_version_unverified` warning before `ready`; with it set below by a test
 * seam, the start emits exactly one, naming the version the CLI's own `--version` prints and the
 * seam's value, and still reaches `ready`. Implements C-E2E-54.
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { ElwoodAgentSession } from "../../src/core/agent-session.ts";
import { parseVersion } from "../../src/core/versions.ts";
import {
  resetNewestVerifiedVersionsForTests,
  setNewestVerifiedVersionForTests,
} from "../../src/core/warnings/version.ts";
import type { ClaudeSessionApi, CodexSessionApi, ElwoodWarningEvent } from "../../src/index.ts";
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
  const { stdout } = await runProbe(userShell(), probeShellCommand(`${agent} --version`, agent), {
    cwd,
  });
  const version = parseVersion(stdout);
  if (version === null) throw new Error(`${agent} --version names no version`);
  return version;
}

/** The session's version warnings up to `ready`, which `start` waits for. */
async function versionWarningsUntilReady(
  start: (onStarted: (session: ElwoodAgentSession) => void) => Promise<unknown>,
): Promise<readonly ElwoodWarningEvent[]> {
  const warnings: ElwoodWarningEvent[] = [];
  await start((session) => {
    session.on("warning", (event) => {
      if (event.code === "agent_version_unverified") warnings.push(event);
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
    assert.deepEqual(await versionWarningsUntilReady(startReady), []);
    setNewestVerifiedVersionForTests("claude", belowEveryRelease);
    const warnings = await versionWarningsUntilReady(startReady);
    assert.deepEqual(
      warnings.map(({ code, ...rest }) => [code, "installedVersion" in rest && rest]),
      [
        [
          "agent_version_unverified",
          expectedFields(sessions[1]!.elwoodSessionId, "claude", installed),
        ],
      ],
    );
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
      assert.deepEqual(await versionWarningsUntilReady(startReady), []);
      setNewestVerifiedVersionForTests("codex", belowEveryRelease);
      const warnings = await versionWarningsUntilReady(startReady);
      assert.deepEqual(
        warnings.map(({ code, ...rest }) => [code, "installedVersion" in rest && rest]),
        [
          [
            "agent_version_unverified",
            expectedFields(sessions[1]!.elwoodSessionId, "codex", installed),
          ],
        ],
      );
    });
  } finally {
    resetNewestVerifiedVersionsForTests();
  }
});

/** The warning's fields other than its code. */
function expectedFields(elwoodSessionId: string, agent: "claude" | "codex", installed: string) {
  const name = agent === "claude" ? "Claude Code" : "Codex CLI";
  return {
    elwoodSessionId,
    agent,
    source: "lifecycle",
    severity: "warning",
    message: `${name} ${installed} is newer than ${belowEveryRelease}, the newest version Elwood was verified on.`,
    installedVersion: installed,
    newestVerifiedVersion: belowEveryRelease,
    raw: installed,
  };
}

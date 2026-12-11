/** Check the pinned CLI's version and its once-per-launch warning in the resume canary (C-E2E-54). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The canary worker checks these observations inside its Node test.
import assert from "node:assert/strict";
import type { ElwoodAgentSession } from "../../../src/core/agent-session.ts";
import {
  type AgentVersionNewerThanVerifiedWarning,
  resetNewestVerifiedVersionsForTests,
  setNewestVerifiedVersionForTests,
} from "../../../src/core/warnings/version.ts";
import type { ElwoodAgentKind } from "../../../src/index.ts";

/** The installer read installedVersion directly from the binary the worker pins for this case. */
export function resumeVersionWarnings(agent: ElwoodAgentKind, installedVersion: string) {
  const lower = "0.0.1";
  const launches: { sessionId: string; warnings: AgentVersionNewerThanVerifiedWarning[] }[] = [];
  setNewestVerifiedVersionForTests(agent, installedVersion);
  return {
    observe(session: ElwoodAgentSession) {
      const warnings: AgentVersionNewerThanVerifiedWarning[] = [];
      launches.push({ sessionId: session.elwoodSessionId, warnings });
      session.on("warning", (warning) => {
        if (warning.code === "agent_version_newer_than_verified") warnings.push(warning);
      });
      // The start's preflight has finished. Its resume compares against the lower threshold.
      setNewestVerifiedVersionForTests(agent, lower);
    },
    verify() {
      assert.equal(launches.length, 2, "expected the original launch and the resume");
      const [start, resumed] = launches;
      assert.ok(start && resumed);
      assert.equal(resumed.sessionId, start.sessionId, "expected the same Elwood session");
      assert.deepEqual(start.warnings, [], "equal installed and verified versions must stay quiet");
      const name = agent === "claude" ? "Claude Code" : "Codex CLI";
      const expected: AgentVersionNewerThanVerifiedWarning = {
        elwoodSessionId: resumed.sessionId,
        agent,
        source: "lifecycle",
        code: "agent_version_newer_than_verified",
        severity: "warning",
        message: `${name} ${installedVersion} is newer than ${lower}, the newest version Elwood was verified on.`,
        installedVersion,
        newestVerifiedVersion: lower,
        raw: installedVersion,
      };
      assert.deepEqual(resumed.warnings, [expected], "resume must emit the installed version once");
    },
    restore: resetNewestVerifiedVersionsForTests,
  };
}

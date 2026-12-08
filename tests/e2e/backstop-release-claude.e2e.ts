/**
 * Real Claude, with the startup gate's configured-composer evidence hidden and no instructions
 * file to fire `InstructionsLoaded`, stands in for a Claude release whose composer Elwood does
 * not recognize. A message queued at start is submitted once at the host's 15-second backstop,
 * its turn ends, and a second message is answered. Implements C-E2E-42 (PRD §5.3, C-API-76).
 */

import { rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { type ClaudeSessionApi, startClaude } from "../../src/index.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { proveBackstopRelease, releaseBackstopMs, releaseTurns } from "./backstop-release.ts";
import { cleanup, makeProject, skipIf, skipReason, skipTurns } from "./helpers.ts";
import { recordPty } from "./pty-record.ts";

test("C-E2E-42 real Claude gets held input at the backstop when its composer goes unrecognized", {
  skip: skipIf(skipReason("claude"), skipTurns),
  timeout: 240_000,
}, async () => {
  setConfiguredComposerHiddenForTests(true);
  const project = makeProject("claude");
  // Claude reports a loaded instructions file as readiness; without one only the backstop can.
  rmSync(join(project.cwd, "AGENTS.md"));
  const record = recordPty();
  const { turns, hooks } = releaseTurns();
  let session: ClaudeSessionApi | undefined;
  try {
    session = await startClaude({
      cwd: project.cwd,
      stateDir: project.stateDir,
      model: "haiku",
      permissionMode: "bypassPermissions",
      autotrust: true,
      readinessBackstopMs: releaseBackstopMs,
      hooks,
    });
    await proveBackstopRelease(session, record, turns);
  } finally {
    await cleanup(session);
    resetRuntimeSeamsForTests();
  }
});

/**
 * Real Claude, set up as C-E2E-42, with a test seam that drops what the backstop's release
 * sends, stands in for a screen Elwood does not recognize swallowing the message queued at
 * start. Claude's hooks never confirm it, and the session warns once, 30 seconds after its
 * Enter. Implements C-E2E-45 (PRD §5.3, C-API-77).
 */

import { rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { type ClaudeSessionApi, startClaude } from "../../src/index.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { setBackstopInputDroppedForTests } from "../../src/runtime/session/backstop-input-seam.ts";
import { proveLostBackstopInput } from "./backstop-input-lost.ts";
import { recordTurns, releaseBackstopMs } from "./backstop-release.ts";
import { cleanup, makeProject, skipIf, skipReason, skipTurns } from "./helpers.ts";
import { recordPty } from "./pty-record.ts";

test("C-E2E-45 real Claude input the backstop sent and lost is reported unconfirmed", {
  skip: skipIf(skipReason("claude"), skipTurns),
  timeout: 240_000,
}, async () => {
  setConfiguredComposerHiddenForTests(true);
  setBackstopInputDroppedForTests(true);
  const project = makeProject("claude");
  // Claude reports a loaded instructions file as readiness; without one only the backstop can.
  rmSync(join(project.cwd, "AGENTS.md"));
  const record = recordPty();
  const { turns, hooks } = recordTurns();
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
    await proveLostBackstopInput(session, record, turns, "Claude");
  } finally {
    await cleanup(session);
    resetRuntimeSeamsForTests();
  }
});

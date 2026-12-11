/**
 * Real Claude, as installed, launched with `autotrust` in a project its private home has not
 * trusted, draws its folder trust question, and Elwood answers it. With trust clearance and the
 * startup gate's configured-composer evidence hidden by test seams, and no instructions file to
 * fire `InstructionsLoaded`, Claude's composer stands in for one Elwood cannot read, so the answer
 * is never confirmed. A message queued at start is still submitted once at the host's 15-second
 * backstop, once the answered question has left the screen, and the session reaches `ready`;
 * a second message then flows as usual (PRD §5.3, §5.4, C-API-76, C-TRUST-01, C-E2E-52).
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTrustClearanceHiddenForTests } from "../../src/core/trust/clearance-seam.ts";
import { type ClaudeSessionApi, startClaude } from "../../src/index.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { setInputLoopSignalsEnabledForTests } from "../../src/runtime/readiness/input-loop-seam.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import {
  lateSubmitSlackMs,
  noWarningAfterHookMs,
  proveAnsweredTrustRelease,
  recordTurns,
  releaseBackstopMs,
  releaseWithinMs,
  turnMs,
} from "./backstop-release.ts";
import { cleanup, makeProject, skipIf, skipReason, skipTurns, waitFor } from "./helpers.ts";
import { recordPty, screenAfter } from "./pty-record.ts";
import { folderTrustScreenVisible } from "./trust-screens.ts";

/** Claude draws its trust question within seconds; the backstop falls 15 seconds after that. */
const backstopWithinMs = 45_000;

test("C-E2E-52 real Claude under autotrust gets held input at the backstop after its answered trust question, its composer unread", {
  skip: skipIf(skipReason("claude"), skipTurns),
  timeout:
    2 * backstopWithinMs + releaseWithinMs + lateSubmitSlackMs + 3 * turnMs + noWarningAfterHookMs,
}, async (t) => {
  let session: ClaudeSessionApi | undefined;
  t.after(async () => {
    const stopped = await cleanup(session).finally(resetRuntimeSeamsForTests);
    assert.ok(stopped, "Claude's stop was not confirmed, so its CLI may still be running");
  });
  setInputLoopSignalsEnabledForTests(false);
  setConfiguredComposerHiddenForTests(true);
  setTrustClearanceHiddenForTests(true);
  const project = makeProject("claude");
  // Without an instructions file Claude emits no InstructionsLoaded readiness hook.
  rmSync(join(project.cwd, "AGENTS.md"));
  const record = recordPty();
  const { turns, hooks } = recordTurns();
  session = await startClaude({
    cwd: project.cwd,
    stateDir: project.stateDir,
    model: "haiku",
    permissionMode: "bypassPermissions",
    autotrust: true,
    readinessBackstopMs: releaseBackstopMs,
    hooks,
  });
  const live = session;
  const writes = () => record.writes.map(({ data }) => data);
  // Recorded from spawn, so an answer written before `startClaude` resolved still counts.
  let trustAnswered = false;
  const answeredTrust = async () => {
    for (const { outputChunksBefore } of record.writes) {
      if (!folderTrustScreenVisible(await screenAfter(record, outputChunksBefore))) continue;
      trustAnswered = true;
      return true;
    }
    return undefined;
  };
  await proveAnsweredTrustRelease({
    session: live,
    writes,
    turns,
    // Some write of Elwood's left while Claude's raw output showed its trust question.
    answered: () => waitFor(answeredTrust, "the trust answer", backstopWithinMs),
    backstopWithinMs,
    answersTurns: true,
    state: () => `trust answered ${trustAnswered}, writes ${JSON.stringify(writes())}`,
  });
});

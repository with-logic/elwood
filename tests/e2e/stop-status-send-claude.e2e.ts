/**
 * Real Claude: a host's `status` listener starts a timer on the `ready` that a turn's `Stop`
 * produces, and the message that timer sends is taken and answered. Releases through 0.9.1
 * refused it as late Stop input, which left Coal Harbor unable to deliver to its agents. Implements
 * C-E2E-44 (PRD §6.3, C-HOOK-04).
 */

import test from "node:test";
import { type ClaudeSessionApi, startClaude } from "../../src/index.ts";
import { cleanup, makeProject, skipIf, skipReason, skipTurns } from "./helpers.ts";
import { proofMs, proveStatusTimerSend } from "./stop-status-send.ts";

test("C-E2E-44 real Claude takes a send from a timer started on the ready its Stop produced", {
  skip: skipIf(skipReason("claude"), skipTurns),
  timeout: proofMs + 60_000,
}, async () => {
  const project = makeProject("claude");
  let session: ClaudeSessionApi | undefined;
  try {
    session = await startClaude({
      cwd: project.cwd,
      stateDir: project.stateDir,
      model: "haiku",
      permissionMode: "bypassPermissions",
      autotrust: true,
    });
    await proveStatusTimerSend(session);
  } finally {
    await cleanup(session);
  }
});

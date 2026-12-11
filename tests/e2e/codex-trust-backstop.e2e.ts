/**
 * Real Codex, as installed, launched with `autotrust` in a new Git repository its private home
 * has not trusted, draws Folder access, and Elwood answers it. With trust clearance and the
 * startup gate's configured-composer evidence hidden by test seams, Codex's composer stands in
 * for one Elwood cannot read, so the answer is never confirmed. A message queued at start is
 * still submitted at the host's 15-second backstop, once the answered prompt has left the
 * screen, and the session reaches `ready`; a second message then flows as usual (PRD §5.3,
 * §5.4, C-API-76, C-TRUST-01, C-E2E-50). A bogus model keeps each turn from using quota; Codex's
 * `UserPromptSubmit` hook fires before the model is refused.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { setTrustClearanceHiddenForTests } from "../../src/core/trust/clearance-seam.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { setInputLoopSignalsEnabledForTests } from "../../src/runtime/readiness/input-loop-seam.ts";
import {
  lateSubmitSlackMs,
  noWarningAfterHookMs,
  proveAnsweredTrustRelease,
  recordTurns,
  releaseBackstopMs,
  releaseWithinMs,
  turnMs,
} from "./backstop-release.ts";
import { startUntrustedCodex } from "./codex-trust-lag.ts";
import { codexAuthMissing, skipIf, skipReason, waitFor } from "./helpers.ts";

/** Under load, 0.164 painted its gate up to 30.6 s after first output (docs/cli-behavior.md). */
const gateWithinMs = 45_000;

test("C-E2E-50 real Codex under autotrust gets held input at the backstop after an answered Folder access, its composer unread", {
  skip: skipIf(skipReason("codex"), codexAuthMissing()),
  timeout:
    2 * gateWithinMs +
    releaseBackstopMs +
    releaseWithinMs +
    lateSubmitSlackMs +
    2 * turnMs +
    noWarningAfterHookMs,
}, async (t) => {
  // The launch resets the seams at teardown.
  setInputLoopSignalsEnabledForTests(false);
  setConfiguredComposerHiddenForTests(true);
  setTrustClearanceHiddenForTests(true);
  const { turns, hooks } = recordTurns();
  const { session, launch } = await startUntrustedCodex(t, {
    startOptions: { readinessBackstopMs: releaseBackstopMs, hooks },
  });
  const state = () => `drawn ${launch.displayed}, writes ${JSON.stringify(launch.writes)}`;
  await proveAnsweredTrustRelease({
    session,
    writes: () => launch.writes,
    turns,
    answered: () =>
      waitFor(
        () => (launch.trustOptionOneWritten ? true : undefined),
        "the Folder access answer",
        gateWithinMs,
      ),
    backstopWithinMs: gateWithinMs + releaseBackstopMs,
    // The bogus model refuses each turn after its `UserPromptSubmit`.
    answersTurns: false,
    state,
  });
  assert.ok(launch.displayed, `Codex never drew Folder access: ${state()}`);
});

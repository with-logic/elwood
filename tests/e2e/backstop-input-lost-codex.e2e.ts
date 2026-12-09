/**
 * Real Codex 0.174.0, set up as C-E2E-42, with a test seam that drops what the backstop's
 * release sends, stands in for a screen Elwood does not recognize swallowing the message queued
 * at start. Codex's hooks never confirm it, and the session warns once, 30 seconds after its
 * Enter. Implements C-E2E-45 (PRD §5.3, C-API-77).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { setBackstopInputDroppedForTests } from "../../src/runtime/session/backstop-input-seam.ts";
import { proveLostBackstopInput } from "./backstop-input-lost.ts";
import { recordTurns, releaseBackstopMs } from "./backstop-release.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import { codexAuthMissing, makeProject, skipIf, skipReason, skipTurns } from "./helpers.ts";
import { installedCodexBinary, pinCodexBinary } from "./pinned/codex.ts";
import { recordPty } from "./pty-record.ts";
import { sandboxedCodexHome } from "./scratch.ts";

const version = "0.174.0";
const binary = installedCodexBinary(version);
// No model turn runs: the seam drops the only message. No update offer: this proof is the release.
const CODEX_CONFIG =
  'model = "gpt-6-luna"\nmodel_reasoning_effort = "low"\ncheck_for_update_on_startup = false\n';

test(`C-E2E-45 real Codex ${version} input the backstop sent and lost is reported unconfirmed`, {
  skip: skipIf(
    skipReason("codex"),
    skipTurns,
    codexAuthMissing(),
    binary === undefined && `requires the installed standalone Codex ${version}`,
  ),
  timeout: 240_000,
}, async (t) => {
  if (binary === undefined) throw new Error(`Codex ${version} is not installed.`);
  t.after(pinCodexBinary(binary));
  // Codex fires SessionStart lazily, on the first turn, so only the backstop can mark readiness.
  setConfiguredComposerHiddenForTests(true);
  setBackstopInputDroppedForTests(true);
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(project, CODEX_CONFIG);
  const record = recordPty();
  const launches = codexLaunches();
  const { turns, hooks } = recordTurns();
  let session: CodexSessionApi | undefined;
  try {
    await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
      session = await launches.track(
        startCodex({
          cwd: project.cwd,
          stateDir: project.stateDir,
          sandbox: "read-only",
          approvalPolicy: "never",
          autotrust: true,
          readinessBackstopMs: releaseBackstopMs,
          hooks,
        }),
      );
      await proveLostBackstopInput(session, record, turns, "Codex");
    });
    // The pinned release drew the screens the release fell on.
    assert.ok(record.output.join("").includes(`v${version}`), `Codex ${version} drew no screen`);
  } finally {
    resetRuntimeSeamsForTests();
  }
});

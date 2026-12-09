/**
 * Real Codex 0.174.0, with the startup gate's configured-composer evidence hidden, stands in
 * for a Codex release whose composer Elwood does not recognize, as 0.174.0's was to Elwood
 * 0.9.0. A message queued at start is submitted once at the host's 15-second backstop, its turn
 * ends, and a second message is answered. Implements C-E2E-42 (PRD §5.3, C-API-76).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { proveBackstopRelease, recordTurns, releaseBackstopMs } from "./backstop-release.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import { codexAuthMissing, makeProject, skipIf, skipReason, skipTurns } from "./helpers.ts";
import { installedCodexBinary, pinCodexBinary } from "./pinned/codex.ts";
import { recordPty } from "./pty-record.ts";
import { sandboxedCodexHome } from "./scratch.ts";

const version = "0.174.0";
const binary = installedCodexBinary(version);
// A small model at low effort: two answered turns. No update offer: this proof is the release.
const CODEX_CONFIG =
  'model = "gpt-6-luna"\nmodel_reasoning_effort = "low"\ncheck_for_update_on_startup = false\n';

test(`C-E2E-42 real Codex ${version} gets held input at the backstop when its composer goes unrecognized`, {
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
      await proveBackstopRelease(session, record, turns);
    });
    // The pinned release drew the screens the release fell on.
    assert.ok(record.output.join("").includes(`v${version}`), `Codex ${version} drew no screen`);
  } finally {
    resetRuntimeSeamsForTests();
  }
});

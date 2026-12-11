/**
 * Real Codex 0.174.0, with the startup gate's configured-composer evidence hidden, stands in
 * for a Codex release whose composer Elwood does not recognize, as 0.174.0's was to Elwood
 * 0.9.0. C-E2E-42: a message queued at start is submitted once at the host's 15-second
 * backstop, its turn ends, a second message is answered, and its hooks confirmed it. C-E2E-45:
 * with a seam dropping what the release sends, the session warns once. C-E2E-46: with a model
 * Codex rejects, Codex's trimmed, LF echo alone confirms a padded CRLF message (PRD §5.3,
 * C-API-76, C-API-77).
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The shared launch checks the pinned release for every test.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { setInputLoopSignalsEnabledForTests } from "../../src/runtime/readiness/input-loop-seam.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { setBackstopInputDroppedForTests } from "../../src/runtime/session/backstop-input-seam.ts";
import { proveEchoConfirms, proveLostBackstopInput } from "./backstop-input.ts";
import { proveBackstopRelease, recordTurns, releaseBackstopMs } from "./backstop-release.ts";
import { smallModelCodexConfig } from "./codex-small-model-config.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import {
  bogusCodexModel,
  codexAuthMissing,
  makeProject,
  skipIf,
  skipReason,
  skipTurns,
} from "./helpers.ts";
import { installedCodexBinary, pinCodexBinary } from "./pinned/codex.ts";
import { type PtyRecord, recordPty } from "./pty-record.ts";
import { sandboxedCodexHome } from "./scratch.ts";

const version = "0.174.0";
const binary = installedCodexBinary(version);
// A small model at low effort: two answered turns. No update offer: this proof is the release.
const CODEX_CONFIG = smallModelCodexConfig;
const missing = binary === undefined && `requires the installed standalone Codex ${version}`;
const testTimeoutMs = 240_000;

type Turns = ReturnType<typeof recordTurns>["turns"];
type Proof = (session: CodexSessionApi, record: PtyRecord, turns: Turns) => Promise<void>;
/** The C-E2E-42 setup's variations: a model Codex rejects, and the drop seam. */
type Variation = { readonly model?: string; readonly dropReleasedInput?: boolean };

/** Launch the pinned Codex as C-E2E-42 does, with `variation`, and run `prove` on it. */
async function withUnrecognizedComposer(t: TestContext, prove: Proof, variation: Variation = {}) {
  if (binary === undefined) throw new Error(`Codex ${version} is not installed.`);
  t.after(pinCodexBinary(binary));
  // Codex fires SessionStart lazily, on the first turn, so only the backstop can mark readiness.
  setInputLoopSignalsEnabledForTests(false);
  setConfiguredComposerHiddenForTests(true);
  setBackstopInputDroppedForTests(variation.dropReleasedInput === true);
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
          ...(variation.model === undefined ? {} : { model: variation.model }),
        }),
      );
      await prove(session, record, turns);
    });
    // The pinned release drew the screens the release fell on.
    assert.ok(record.output.join("").includes(`v${version}`), `Codex ${version} drew no screen`);
  } finally {
    resetRuntimeSeamsForTests();
  }
}

test(
  `C-E2E-42 real Codex ${version} gets held input at the backstop when its composer goes unrecognized`,
  {
    skip: skipIf(skipReason("codex"), skipTurns, codexAuthMissing(), missing),
    timeout: testTimeoutMs,
  },
  (t) => withUnrecognizedComposer(t, proveBackstopRelease),
);

// No model turn runs: the seam drops the only message.
test(
  `C-E2E-45 real Codex ${version} input the backstop sent and lost is reported unconfirmed`,
  {
    skip: skipIf(skipReason("codex"), codexAuthMissing(), missing),
    timeout: testTimeoutMs,
  },
  (t) =>
    withUnrecognizedComposer(
      t,
      (session, record, turns) => proveLostBackstopInput(session, record, turns, "Codex"),
      { dropReleasedInput: true },
    ),
);

test(
  `C-E2E-46 real Codex ${version} confirms a padded message the backstop sent by its echo alone`,
  {
    skip: skipIf(skipReason("codex"), skipTurns, codexAuthMissing(), missing),
    timeout: testTimeoutMs,
  },
  (t) => withUnrecognizedComposer(t, proveEchoConfirms, { model: bogusCodexModel }),
);

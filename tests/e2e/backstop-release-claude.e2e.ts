/**
 * Real Claude, with the startup gate's configured-composer evidence hidden and no instructions
 * file to fire `InstructionsLoaded`, stands in for a Claude release whose composer Elwood does
 * not recognize. C-E2E-42: a message queued at start is submitted once at the host's 15-second
 * backstop, its turn ends, a second message is answered, and its hooks confirmed it. C-E2E-45:
 * with a seam dropping what the release sends, the session warns once. C-E2E-46: with a model
 * Claude rejects, Claude's composer echo alone confirms a padded CRLF message (PRD §5.3,
 * C-API-76, C-API-77).
 */

import { rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { type ClaudeSessionApi, startClaude } from "../../src/index.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { setInputLoopSignalsEnabledForTests } from "../../src/runtime/readiness/input-loop-seam.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { setBackstopInputDroppedForTests } from "../../src/runtime/session/backstop-input-seam.ts";
import { proveEchoConfirms, proveLostBackstopInput } from "./backstop-input.ts";
import { proveBackstopRelease, recordTurns, releaseBackstopMs } from "./backstop-release.ts";
import {
  bogusClaudeModel,
  cleanup,
  makeProject,
  skipIf,
  skipReason,
  skipTurns,
} from "./helpers.ts";
import { type PtyRecord, recordPty } from "./pty-record.ts";

const testTimeoutMs = 240_000;

type Turns = ReturnType<typeof recordTurns>["turns"];
type Proof = (session: ClaudeSessionApi, record: PtyRecord, turns: Turns) => Promise<void>;
/** The C-E2E-42 setup's variations: a model Claude rejects, and the drop seam. */
type Variation = { readonly model?: string; readonly dropReleasedInput?: boolean };

/** Launch Claude as C-E2E-42 does, with `variation`, and run `prove` on it. */
async function withUnrecognizedComposer(prove: Proof, variation: Variation = {}) {
  setInputLoopSignalsEnabledForTests(false);
  setConfiguredComposerHiddenForTests(true);
  setBackstopInputDroppedForTests(variation.dropReleasedInput === true);
  const project = makeProject("claude");
  // Without an instructions file Claude emits no InstructionsLoaded readiness hook.
  rmSync(join(project.cwd, "AGENTS.md"));
  const record = recordPty();
  const { turns, hooks } = recordTurns();
  let session: ClaudeSessionApi | undefined;
  try {
    session = await startClaude({
      cwd: project.cwd,
      stateDir: project.stateDir,
      model: variation.model ?? "haiku",
      permissionMode: "bypassPermissions",
      autotrust: true,
      readinessBackstopMs: releaseBackstopMs,
      hooks,
    });
    await prove(session, record, turns);
  } finally {
    await cleanup(session);
    resetRuntimeSeamsForTests();
  }
}

test(
  "C-E2E-42 real Claude gets held input at the backstop when its composer goes unrecognized",
  {
    skip: skipIf(skipReason("claude"), skipTurns),
    timeout: testTimeoutMs,
  },
  () => withUnrecognizedComposer(proveBackstopRelease),
);

// No model turn runs: the seam drops the only message.
test(
  "C-E2E-45 real Claude input the backstop sent and lost is reported unconfirmed",
  {
    skip: skipIf(skipReason("claude")),
    timeout: testTimeoutMs,
  },
  () =>
    withUnrecognizedComposer(
      (session, record, turns) => proveLostBackstopInput(session, record, turns, "Claude"),
      { dropReleasedInput: true },
    ),
);

test(
  "C-E2E-46 real Claude confirms a padded message the backstop sent by its echo alone",
  {
    skip: skipIf(skipReason("claude"), skipTurns),
    timeout: testTimeoutMs,
  },
  () => withUnrecognizedComposer(proveEchoConfirms, { model: bogusClaudeModel }),
);

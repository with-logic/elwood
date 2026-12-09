/**
 * Real Codex 0.174.0: a host's `status` listener starts a timer on the `ready` that a turn's
 * `Stop` produces, and the message that timer sends is taken and answered. Releases through
 * 0.9.1 refused it as late Stop input, which left Coal Harbor unable to deliver to its agents.
 * Implements C-E2E-44 (PRD §6.3, §7A.4, C-HOOK-04).
 */

import test from "node:test";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import { codexAuthMissing, makeProject, skipIf, skipReason, skipTurns } from "./helpers.ts";
import { installedCodexBinary, pinCodexBinary } from "./pinned/codex.ts";
import { sandboxedCodexHome } from "./scratch.ts";
import { proofMs, proveStatusTimerSend } from "./stop-status-send.ts";

const version = "0.174.0";
const binary = installedCodexBinary(version);
// A small model at low effort: two answered turns. No update offer: this proof is the send.
const CODEX_CONFIG =
  'model = "gpt-6-luna"\nmodel_reasoning_effort = "low"\ncheck_for_update_on_startup = false\n';

test(`C-E2E-44 real Codex ${version} takes a send from a timer started on the ready its Stop produced`, {
  skip: skipIf(
    skipReason("codex"),
    skipTurns,
    codexAuthMissing(),
    binary === undefined && `requires the installed standalone Codex ${version}`,
  ),
  timeout: proofMs + 60_000,
}, async (t) => {
  if (binary === undefined) throw new Error(`Codex ${version} is not installed.`);
  t.after(pinCodexBinary(binary));
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(project, CODEX_CONFIG);
  const launches = codexLaunches();
  let session: CodexSessionApi | undefined;
  await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
    session = await launches.track(
      startCodex({
        cwd: project.cwd,
        stateDir: project.stateDir,
        sandbox: "read-only",
        approvalPolicy: "never",
        autotrust: true,
      }),
    );
    await proveStatusTimerSend(session);
  });
});

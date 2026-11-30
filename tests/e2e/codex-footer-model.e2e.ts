/**
 * Real Codex started on a model whose name is not a `gpt-` name reaches `ready` (PRD §5.3,
 * C-CODEX-28, C-E2E-38). Codex names such a model in its status footer as it was given,
 * as it does a custom provider's model. The test sends no turn, so it uses no model quota:
 * Codex lists its models and paints the footer without one, and it only warns that the
 * ChatGPT model list does not include the name.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { waitForCondition } from "./bounded-steps.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import {
  codexAuthMissing,
  makeProject,
  sandboxedCodexHome,
  skipIf,
  skipReason,
} from "./helpers.ts";

/** A model name with no `gpt-` prefix, which no catalog lists. */
const model = "elwood-footer-model";
// Codex paints its footer once its model list loads, 10 to 20 s after launch under load.
const readyTimeoutMs = 60_000;
const testTimeoutMs = 120_000;

test("C-E2E-38 real Codex on a model that is not a gpt- name reaches ready without a turn", {
  skip: skipIf(skipReason("codex"), codexAuthMissing()),
  timeout: testTimeoutMs,
}, async () => {
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(project, "check_for_update_on_startup = false\n");
  const launches = codexLaunches();
  const started: CodexSessionApi[] = [];
  await runCodexTest({ sessions: () => started, sandbox, launches }, async () => {
    const session = await launches.track(
      startCodex({
        cwd: project.cwd,
        stateDir: project.stateDir,
        sandbox: "read-only",
        approvalPolicy: "never",
        autotrust: true,
        autoupdate: false,
        hooks: {},
        model,
      }),
    );
    started.push(session);
    const attention: string[] = [];
    session.on("activity", (event) => {
      if (event.kind === "attention") attention.push(event.label);
    });
    await waitForCondition(session, () => session.status === "ready", "ready", readyTimeoutMs);
    assert.deepEqual(attention, [], "no startup screen needed the host");
    const footer = new RegExp(`^  ${model} default · `, "m");
    assert.match(session.terminal.snapshot().text, footer, "the footer names the model");
  });
});

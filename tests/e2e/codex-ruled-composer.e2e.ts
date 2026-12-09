/**
 * Real Codex 0.174.0 rules its composer off with a row of `─` above it and another beneath it,
 * where 0.173.0 leaves the row beneath blank. Elwood 0.9.0 read the rule beneath as an unknown
 * row, so the session never reached `ready` and held queued input forever. Here the session
 * reaches `ready` on that composer, a message queued before readiness is submitted once and
 * answered, and the turn end is read from the screen as well as from Codex's `Stop` hook
 * (PRD §5.3, C-CODEX-29, C-E2E-41).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { type CodexSessionApi, type ElwoodSessionStatus, startCodex } from "../../src/index.ts";
import { waitForCondition } from "./bounded-steps.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import {
  codexAuthMissing,
  makeProject,
  sandboxedCodexHome,
  skipIf,
  skipReason,
  skipTurns,
} from "./helpers.ts";
import { installedCodexBinary, pinCodexBinary } from "./pinned/codex.ts";

const version = "0.174.0";
const binary = installedCodexBinary(version);
// A small model at low effort: one answered turn. No update offer: this proof is the composer.
const CODEX_CONFIG =
  'model = "gpt-6-luna"\nmodel_reasoning_effort = "low"\ncheck_for_update_on_startup = false\n';
const size = { cols: 70, rows: 40 };
const rule = "─".repeat(size.cols);
const ONE = "Reply exactly: ONE. Do not use tools.";
const READY_MS = 60_000;
const TURN_MS = 60_000;

test(`C-E2E-41 real Codex ${version} reaches ready on its ruled composer, submits queued input once and ends the turn`, {
  skip: skipIf(
    skipReason("codex"),
    skipTurns,
    codexAuthMissing(),
    binary === undefined && `requires the installed standalone Codex ${version}`,
  ),
  timeout: READY_MS + TURN_MS + 60_000,
}, async (t) => {
  assert.ok(binary !== undefined);
  t.after(pinCodexBinary(binary));
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(project, CODEX_CONFIG);
  const launches = codexLaunches();
  let session: CodexSessionApi | undefined;
  await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
    const prompts: string[] = [];
    let stops = 0;
    const active = await launches.track(
      startCodex({
        cwd: project.cwd,
        stateDir: project.stateDir,
        sandbox: "read-only",
        approvalPolicy: "never",
        autotrust: true,
        // A monochrome terminal can render a blank row even on 0.174.0.
        env: { TERM: "xterm-256color", COLORTERM: "truecolor", NO_COLOR: undefined },
        initialSize: size,
        hooks: {
          UserPromptSubmit: (event) => {
            prompts.push(event.prompt);
          },
          Stop: () => {
            stops += 1;
          },
        },
      }),
    );
    session = active;
    const screen = () => active.terminal.snapshot().text;
    const statuses: ElwoodSessionStatus[] = [];
    active.on("status", (event) => statuses.push(event.status));
    let submitted = false;
    // Queued before readiness, so only a recognized composer can release it.
    const queued = active.sendMessage(ONE).finally(() => {
      submitted = true;
    });
    // A failed run tears the session down with this send still queued.
    queued.catch(() => {});
    await waitForCondition(active, () => active.status === "ready", "ready", READY_MS);
    // The proof needs the version under test and its rule beneath the composer.
    assert.match(screen(), new RegExp(`OpenAI Codex \\(v${version.replaceAll(".", "\\.")}\\)`));
    await waitForCondition(active, () => submitted, "queued ONE submitted", READY_MS);
    await queued;
    await waitForCondition(active, () => stops >= 1, "queued ONE answered", TURN_MS);
    await waitForCondition(active, () => active.status === "ready", "ready after ONE", TURN_MS);
    const rows = screen().split("\n");
    const composer = rows.findLastIndex((row) => /^› /.test(row));
    assert.equal(rows[composer + 1]?.trimEnd(), rule, `a rule beneath the composer:\n${screen()}`);
    assert.deepEqual(prompts, [ONE]);
    assert.ok(statuses.includes("running"), `the turn was seen: ${statuses.join(" → ")}`);
    // The screen, not only the hook, saw the turn end on the ruled composer.
    await waitForCondition(
      active,
      () =>
        active.statusDecisions().some((decision) => decision.evidence === "rendered_turn_ended"),
      "the rendered turn end",
      TURN_MS,
    );
    // Still once: a release of the message again at the next ready would show up by now.
    assert.deepEqual(prompts, [ONE]);
    assert.equal(active.status, "ready");
  });
});

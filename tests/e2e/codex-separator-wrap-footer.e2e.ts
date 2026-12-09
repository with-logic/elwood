/**
 * Real Codex, as installed, at 40 columns with a model name that leaves room for ` ·` beside
 * its status row but not the path after it, carries the separator to the next footer row.
 * Elwood reads that footer as the configured composer, so the session reaches `ready` from it,
 * before the readiness backstop and with no `initial_ready_backstop` warning. That holds for a
 * GPT name and for a name that is not one, whose status row then carries no directory (PRD
 * §5.3, C-CODEX-26, C-CODEX-28, C-E2E-48). A model Codex does not know keeps any stray turn
 * from using quota.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { type CodexSessionApi, type ElwoodWarningEvent, startCodex } from "../../src/index.ts";
import { codexLaunches, endCodexTestAfter } from "./codex-test-end.ts";
import {
  bogusCodexModel,
  codexAuthMissing,
  makeProject,
  sandboxedCodexHome,
  skipIf,
  skipReason,
} from "./helpers.ts";

const cols = 40;
/** Well before the 60-second backstop, after which readiness no longer needs the composer. */
const readyWithinMs = 40_000;
/** Both 28 characters, so each status row ends at 38 columns, as `bogusCodexModel`'s does. */
const models = [
  ["a GPT name", bogusCodexModel],
  ["a name that is not a GPT name", "elwood-footer-model-nonexist"],
] as const;

for (const [kind, model] of models) {
  test(`C-E2E-48 real Codex at 40 columns reaches ready from a footer whose separator wrapped, with ${kind}`, {
    skip: skipIf(skipReason("codex"), codexAuthMissing()),
    timeout: readyWithinMs + 60_000,
  }, async (t) => {
    // Outside a Git repository Codex asks no folder trust, so the composer is the first screen.
    const project = makeProject("codex");
    const sandbox = sandboxedCodexHome(project, "check_for_update_on_startup = false\n");
    let session: CodexSessionApi | undefined;
    const launches = codexLaunches();
    t.after(() => endCodexTestAfter(t, { sessions: [session], sandbox, launches }));
    const warnings: ElwoodWarningEvent[] = [];
    const live = await launches.track(
      startCodex({
        cwd: project.cwd,
        stateDir: project.stateDir,
        model,
        initialSize: { cols, rows: 30 },
      }),
    );
    session = live;
    live.on("warning", (warning) => warnings.push(warning));
    const rows = () =>
      live.terminal
        .snapshot()
        .text.split("\n")
        .map((row) => row.trimEnd());
    // Failures name the status and row widths only: the screen can show account details.
    const summary = () => `status ${live.status}; row widths ${rows().map((row) => row.length)}`;
    await live
      .waitForStatus((status) => status === "ready", readyWithinMs)
      .catch((error) => {
        throw new Error(`not ready within ${readyWithinMs} ms (${summary()})`, { cause: error });
      });
    const footer = rows();
    const statusRowIndex = footer.findIndex((row) => row.startsWith(`  ${model} `));
    // The geometry under test: the status row ends with room for ` ·`, the next row starts with it.
    assert.ok(
      statusRowIndex > 0 && footer[statusRowIndex]!.length + 2 <= cols,
      `no short status row (${summary()})`,
    );
    assert.ok(
      /^ {2}· \//.test(footer[statusRowIndex + 1] ?? ""),
      `no separator row (${summary()})`,
    );
    assert.deepEqual(
      warnings.map(({ code }) => code).filter((code) => code === "initial_ready_backstop"),
      [],
    );
  });
}

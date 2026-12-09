/**
 * Real Codex, as installed, at 40 columns with a model name that leaves room for ` ·` beside
 * its status row but not the path after it, carries the separator to the next footer row.
 * Elwood reads that footer as the configured composer, so the session reaches `ready` from it,
 * before the readiness backstop and with no `initial_ready_backstop` warning (PRD §5.3,
 * C-CODEX-26, C-E2E-48). A model Codex does not know keeps any stray turn from using quota.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { type CodexSessionApi, type ElwoodWarningEvent, startCodex } from "../../src/index.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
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

test("C-E2E-48 real Codex at 40 columns reaches ready from a footer whose separator wrapped", {
  skip: skipIf(skipReason("codex"), codexAuthMissing()),
  timeout: readyWithinMs + 60_000,
}, async (t) => {
  // Outside a Git repository Codex asks no folder trust, so the composer is the first screen.
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(project, "check_for_update_on_startup = false\n");
  let session: CodexSessionApi | undefined;
  const launches = codexLaunches();
  t.after(async () => {
    try {
      await endCodexTestAfter(t, { sessions: [session], sandbox, launches });
    } finally {
      resetRuntimeSeamsForTests();
    }
  });
  const warnings: ElwoodWarningEvent[] = [];
  const live = await launches.track(
    startCodex({
      cwd: project.cwd,
      stateDir: project.stateDir,
      model: bogusCodexModel,
      initialSize: { cols, rows: 30 },
    }),
  );
  session = live;
  live.on("warning", (warning) => warnings.push(warning));
  const screen = () => live.terminal.snapshot().text;
  await live
    .waitForStatus((status) => status === "ready", readyWithinMs)
    .catch((error) => {
      throw new Error(`${String(error)}\n${screen()}`);
    });
  const rows = screen()
    .split("\n")
    .map((row) => row.trimEnd());
  const status = rows.findIndex((row) => row.startsWith(`  ${bogusCodexModel} `));
  // The geometry under test: the status row ends with room for ` ·`, the next row starts with it.
  assert.ok(status > 0 && rows[status]!.length + 2 <= cols, `no short status row:\n${screen()}`);
  assert.match(rows[status + 1] ?? "", /^ {2}· \//, `no separator row:\n${screen()}`);
  assert.deepEqual(
    warnings.map(({ code }) => code).filter((code) => code === "initial_ready_backstop"),
    [],
  );
});

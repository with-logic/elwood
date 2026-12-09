/**
 * Real Codex, as installed, launched with `autotrust` in a new Git repository its private
 * home has not trusted, draws Folder access. Elwood answers it for the launch folder with no
 * person, at 100 columns and at 70, where the folder path and the explanation wrap, and the
 * session reaches `ready` without ever reporting `blocked` (PRD §5.4, C-TRUST-02, C-E2E-47).
 * A bogus model keeps any stray turn from using quota.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test, { type TestContext } from "node:test";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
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
import { holdCliOutput, outputMatcher } from "./output-hold.ts";

/** Under load, 0.164 painted its gate up to 30.6 s after first output (docs/cli-behavior.md). */
const readyWithinMs = 90_000;

async function launchUntrusted(t: TestContext, cols: number) {
  const project = makeProject("codex");
  execFileSync("git", ["init", "-q", project.cwd]);
  const sandbox = sandboxedCodexHome(project, "check_for_update_on_startup = false\n");
  const drawn = { folderAccess: outputMatcher(/Folderaccess.*Trustthisfolder\?/i), shown: false };
  const writes: string[] = [];
  holdCliOutput({
    output: (data) => {
      drawn.shown = drawn.folderAccess(data);
    },
    input: (data) => {
      writes.push(data);
    },
  });
  let session: CodexSessionApi | undefined;
  const launches = codexLaunches();
  t.after(async () => {
    try {
      await endCodexTestAfter(t, { sessions: [session], sandbox, launches });
    } finally {
      resetRuntimeSeamsForTests();
    }
  });
  const statuses: string[] = [];
  session = await launches.track(
    startCodex({
      cwd: project.cwd,
      stateDir: project.stateDir,
      model: bogusCodexModel,
      autotrust: true,
      initialSize: { cols, rows: 30 },
    }),
  );
  session.on("status", ({ status }) => statuses.push(status));
  statuses.push(session.status);
  await session.waitForStatus((status) => status === "ready", readyWithinMs);
  return { drawn, writes, statuses };
}

for (const cols of [100, 70]) {
  test(`C-E2E-47 real Codex under autotrust answers Folder access for its launch folder at ${cols} columns`, {
    skip: skipIf(skipReason("codex"), codexAuthMissing()),
    timeout: readyWithinMs + 60_000,
  }, async (t) => {
    const { drawn, writes, statuses } = await launchUntrusted(t, cols);
    assert.ok(drawn.shown, "Codex never drew Folder access: the launch folder was already trusted");
    assert.ok(
      writes.includes("1\r"),
      `Elwood never answered Folder access: ${JSON.stringify(writes)}`,
    );
    assert.ok(!statuses.includes("blocked"), `the session was blocked: ${statuses.join(" → ")}`);
  });
}

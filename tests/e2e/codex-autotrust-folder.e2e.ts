/**
 * Real Codex, as installed, launched with `autotrust` in a new Git repository its private
 * home has not trusted, draws Folder access. Elwood answers it for the launch folder with no
 * person, at 100 columns and at 70, where the folder path and the explanation wrap, and the
 * session reaches `ready` without ever reporting `blocked` (PRD §5.4, C-TRUST-02, C-E2E-47).
 * A bogus model keeps any stray turn from using quota.
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { ElwoodSessionStatus } from "../../src/index.ts";
import { startUntrustedCodex } from "./codex-trust-lag.ts";
import { codexAuthMissing, skipIf, skipReason } from "./helpers.ts";

/** Under load, 0.164 painted its gate up to 30.6 s after first output (docs/cli-behavior.md). */
const readyWithinMs = 90_000;
/** Codex wraps the path at `cols − 4`: one row at 100 columns and two at 70, on any temp root. */
const launchPathLength = 90;

for (const cols of [100, 70]) {
  test(`C-E2E-47 real Codex under autotrust answers Folder access for its launch folder at ${cols} columns`, {
    skip: skipIf(skipReason("codex"), codexAuthMissing()),
    timeout: readyWithinMs + 60_000,
  }, async (t) => {
    const { session, launch } = await startUntrustedCodex(t, {
      cols,
      pathLength: launchPathLength,
    });
    const statuses: ElwoodSessionStatus[] = [session.status];
    session.on("status", ({ status }) => statuses.push(status));
    const state = () =>
      `drawn ${launch.displayed}, writes ${JSON.stringify(launch.writes)}, statuses ${statuses.join(" → ")}`;
    await session
      .waitForStatus((status) => status === "ready" || status === "blocked", readyWithinMs)
      .catch((error: unknown) => {
        throw new Error(`${String(error)}; ${state()}`);
      });
    assert.ok(
      launch.displayed,
      `Codex never drew Folder access, so it trusted the folder: ${state()}`,
    );
    assert.ok(launch.writes.includes("1\r"), `Elwood never answered Folder access: ${state()}`);
    assert.ok(!statuses.includes("blocked"), `the session was blocked: ${state()}`);
  });
}

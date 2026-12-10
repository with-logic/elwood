/**
 * A real Codex started on a home with no login, through a zsh login profile whose `.zshrc` alone
 * exports a fake `OPENAI_API_KEY` that does not start with `sk-`, is taken by raw keys to its API
 * key page, which shows the key unmasked. With a test seam hiding the sign-in screens from the
 * rule that gives the reports fixed text, the page stands in for a screen Elwood does not
 * recognize: the deadline's and the backstop's `unrecognized_startup` activities carry the
 * screen with the key masked, at Elwood's default width and at 40 columns. The key fits the
 * page's field at 40 columns: Codex 0.175.0 cuts a longer one at the field's width
 * (docs/cli-behavior.md), and a part of a value stays (§5.4). Implements C-E2E-53 (PRD §4.2,
 * §5.4, C-PTY-10, C-ATTN-06, C-ATTN-11).
 *
 * Neither this process's environment nor the session's `env` option has the key: only the
 * launch shell's startup file exports it, so only the launch's own digest can mask it. The test
 * confirms that the page shows the fake key before it judges the reports, and no assertion
 * message prints the screen.
 */

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { setSignInScreensHiddenForTests } from "../../src/runtime/readiness/sign-in-screen-seam.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { openApiKeyPage, setEnv } from "./codex-api-key-page.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import { notZsh } from "./exporting-zdotdir.ts";
import { makeProject, skipIf, skipReason } from "./helpers.ts";
import { recordPty } from "./pty-record.ts";
import { sandboxedCodexHome } from "./scratch.ts";
import { watchBackstop } from "./unrecognized-startup.ts";

/** A key in no `sk-` shape, which fits the 38 columns of the page's field at 40 columns. */
const fakeKey = "azk-elwood-fake-0123456789abcdef0123";
const readinessBackstopMs = 15_000;

for (const cols of [undefined, 40]) {
  const width = cols === undefined ? "Elwood's default width" : `${cols} columns`;
  test(`C-E2E-53 Codex's reports mask a key its launch shell's startup file exports, at ${width}`, {
    skip: skipIf(skipReason("codex"), notZsh),
    timeout: 240_000,
  }, async () => {
    const project = makeProject("codex");
    const sandbox = sandboxedCodexHome(project, "check_for_update_on_startup = false\n", {
      login: false,
    });
    const zdotdir = join(project.cwd, "key-zdotdir");
    mkdirSync(zdotdir);
    writeFileSync(join(zdotdir, ".zshrc"), `export OPENAI_API_KEY='${fakeKey}'\n`);
    const restore = [setEnv("ZDOTDIR", zdotdir), setEnv("OPENAI_API_KEY", undefined)];
    setSignInScreensHiddenForTests(true);
    const record = recordPty();
    const launches = codexLaunches();
    let session: CodexSessionApi | undefined;
    try {
      await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
        session = await launches.track(
          startCodex({
            cwd: project.cwd,
            stateDir: project.stateDir,
            readinessBackstopMs,
            ...(cols !== undefined && { initialSize: { cols, rows: 40 } }),
          }),
        );
        const active = session;
        const backstopOnTime = watchBackstop(active, record, readinessBackstopMs);
        const page = await openApiKeyPage(active, record, fakeKey);

        await backstopOnTime();
        assert.ok(page.shown(), "the API key page still shows the key at the backstop");
        // Compared as booleans, so no failure prints the page.
        const pieces = Array.from({ length: fakeKey.length - 7 }, (_, at) =>
          fakeKey.slice(at, at + 8),
        );
        assert.deepEqual(
          page
            .reports()
            .map(({ label, text }) => [
              label,
              text.includes("[REDACTED]"),
              pieces.some((piece) => text.includes(piece)),
            ]),
          [
            ["initial_ready_deadline", true, false],
            ["initial_ready_backstop", true, false],
          ],
          "one masked report from the deadline and one from the backstop, with no piece of the key",
        );
        const all = page.activitiesJson();
        assert.ok(
          !pieces.some((piece) => all.includes(piece)),
          "no activity has a piece of the key",
        );
        page.assertOnlyTestKeysWritten();
      });
    } finally {
      for (const undo of restore.reverse()) undo();
      resetRuntimeSeamsForTests();
    }
  });
}

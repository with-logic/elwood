/**
 * A real Codex started on a home with no login, with a fake `OPENAI_API_KEY` that does not
 * start with `sk-` set only in this process's environment, is taken by raw keys to its API key
 * page before the readiness deadline. Codex shows the key there unmasked; neither the
 * deadline's nor the backstop's `unrecognized_startup` activity carries it, as both carry
 * `[REDACTED: sign-in screen]`. Implements C-E2E-49 (PRD §5.4, C-ATTN-06, C-ATTN-11).
 *
 * The CLI starts through a private, empty `ZDOTDIR`, so none of the user's startup files can
 * export a real key over the fake one. The test confirms that the page shows the fake key
 * before it judges the reports, and no assertion message prints the screen.
 */

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { signInScreenText } from "../../src/core/activity/startup.ts";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import { notZsh } from "./exporting-zdotdir.ts";
import { makeProject, observeSession, skipIf, skipReason, waitFor } from "./helpers.ts";
import { recordPty } from "./pty-record.ts";
import { sandboxedCodexHome } from "./scratch.ts";
import { isTerminalProtocolReply } from "./terminal-protocol-reply.ts";
import { watchBackstop } from "./unrecognized-startup.ts";

/** A key in no `sk-` shape, which only the sign-in screen rule keeps out of the reports. */
const fakeKey = "azk-elwood-fake-0123456789abcdef";
const readinessBackstopMs = 15_000;
const keys = ["3", "\r", "\r"] as const;

/** Sets `name` in this process's environment and returns the function that restores it. */
function setEnv(name: string, value: string): () => void {
  const previous = process.env[name];
  process.env[name] = value;
  return () => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  };
}

test("C-E2E-49 Codex's API key page is reported without the key it shows", {
  skip: skipIf(skipReason("codex"), notZsh),
  timeout: 240_000,
}, async () => {
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(project, "check_for_update_on_startup = false\n", {
    login: false,
  });
  const zdotdir = join(project.cwd, "empty-zdotdir");
  mkdirSync(zdotdir);
  const restore = [setEnv("ZDOTDIR", zdotdir), setEnv("OPENAI_API_KEY", fakeKey)];
  const record = recordPty();
  const launches = codexLaunches();
  let session: CodexSessionApi | undefined;
  try {
    await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
      session = await launches.track(
        startCodex({ cwd: project.cwd, stateDir: project.stateDir, readinessBackstopMs }),
      );
      const active = session;
      const observed = observeSession(active);
      const backstopOnTime = watchBackstop(active, record, readinessBackstopMs);
      const screen = () => active.terminal.snapshot().text;
      const reports = () =>
        observed.activities.flatMap((event) =>
          event.kind === "unrecognized_startup" ? [event] : [],
        );
      // Sign in another way, then its first choice: the OpenAI API key page.
      await waitFor(() => screen().includes("Sign in with ChatGPT"), "the sign-in screen", 20_000);
      await active.sendKeys(keys[0]);
      await active.sendKeys(keys[1]);
      await waitFor(() => screen().includes("Use an OpenAI API key"), "the sign-in choices", 5_000);
      await active.sendKeys(keys[2]);
      // Codex draws the page a moment before the line naming the key it found, and the key.
      await waitFor(
        () => screen().includes(fakeKey),
        "the API key page showing the fake key",
        5_000,
      );
      assert.deepEqual(reports(), [], "the API key page was up before the readiness deadline");

      await backstopOnTime();
      assert.ok(screen().includes(fakeKey), "the API key page is still up at the backstop");
      assert.deepEqual(
        reports().map(({ label }) => label),
        ["initial_ready_deadline", "initial_ready_backstop"],
      );
      for (const { text } of reports()) {
        assert.ok(text === signInScreenText, "the report carries its fixed text, not the page");
      }
      assert.ok(!JSON.stringify(observed.activities).includes(fakeKey), "no activity has the key");
      // Only the test's own keys reached the page: Elwood wrote nothing to it.
      const written = record.writes
        .map(({ data }) => data)
        .filter((data) => !isTerminalProtocolReply(data));
      assert.deepEqual(written, [...keys]);
    });
  } finally {
    for (const undo of restore.reverse()) undo();
    resetRuntimeSeamsForTests();
  }
});

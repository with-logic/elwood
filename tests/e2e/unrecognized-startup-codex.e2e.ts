/**
 * A real Codex started on a home with no login opens on its sign-in screen, which Elwood
 * does not recognize. From the readiness deadline the session is `blocked` on it, reported
 * as `[REDACTED: start showed a sign-in screen]` rather than its text, and nothing is written to it. With
 * `readinessBackstopMs` at 15 seconds, the backstop warns then, naming that time, and nothing
 * is written after it either: the sign-in screen is on the startup denylist, so the
 * backstop's release never falls on it. Implements C-E2E-31 (PRD §5.4, C-ATTN-06, C-ATTN-11,
 * C-API-75, C-API-76).
 *
 * The test never moves past the first sign-in page: Codex's API-key page prefills the key
 * from the environment, which the launch shell's startup files can export, and would show
 * it on screen. Assertion messages therefore never print the screen.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { redactedSignInScreenText } from "../../src/core/activity/startup.ts";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import { makeProject, skipIf, skipReason } from "./helpers.ts";
import { recordPty } from "./pty-record.ts";
import { sandboxedCodexHome } from "./scratch.ts";
import { awaitStartupBlock, watchBackstop } from "./unrecognized-startup.ts";

/** The host's backstop: past the readiness deadline, well short of the 60-second default. */
const readinessBackstopMs = 15_000;

test("C-E2E-31 Codex's sign-in screen blocks the session, and nothing is written to it", {
  skip: skipIf(skipReason("codex")),
  timeout: 240_000,
}, async () => {
  const project = makeProject("codex");
  // Without a login Codex asks how to sign in.
  const sandbox = sandboxedCodexHome(project, "check_for_update_on_startup = false\n", {
    login: false,
  });
  const record = recordPty();
  const launches = codexLaunches();
  let session: CodexSessionApi | undefined;
  try {
    // The sandbox is removed only once the session is confirmed gone, and kept otherwise.
    await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
      session = await launches.track(
        startCodex({
          cwd: project.cwd,
          stateDir: project.stateDir,
          autotrust: true,
          readinessBackstopMs,
        }),
      );
      const active = session;
      const backstopOnTime = watchBackstop(active, record, readinessBackstopMs);
      const sent = active.sendMessage("Reply with the single word PONG.");
      const { observed, outcome, input } = await awaitStartupBlock(active, record, sent, {
        label: "codex-unrecognized-startup",
        screen: "Sign in with ChatGPT",
        reported: redactedSignInScreenText,
      });
      // The backstop warns at the host's time, and still holds the screen.
      await backstopOnTime();
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      assert.equal(active.status, "blocked");
      assert.ok(active.terminal.snapshot().text.includes("Sign in with ChatGPT"));
      assert.equal(outcome.current, "pending", "the queued message is still held");
      assert.deepEqual(input(), [], "nothing was written to the sign-in screen");
      // Once from the deadline, however it animates, and once more by the backstop (C-ATTN-06).
      const reports = observed.activities.flatMap((event) =>
        event.kind === "unrecognized_startup" ? [event.label] : [],
      );
      assert.deepEqual(reports, ["initial_ready_deadline", "initial_ready_backstop"]);
      const texts = observed.activities.flatMap((event) =>
        event.kind === "unrecognized_startup" ? [event.text] : [],
      );
      assert.ok(
        texts.every((text) => text === redactedSignInScreenText),
        "each report carries its fixed text, not the screen",
      );
    });
  } finally {
    resetRuntimeSeamsForTests();
  }
});

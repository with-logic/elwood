/**
 * A real Claude first launch opens on screens Elwood does not recognize. From the readiness
 * deadline the session is `blocked` on them with their text, the host answers them with
 * raw keys, and a message queued at start is then submitted onto the verified composer.
 * With `readinessBackstopMs` at 15 seconds the backstop warns then, naming that time, and
 * nothing is written to the screen: the picker is on the startup denylist, so the
 * backstop's release never falls on it. Implements C-E2E-30 (PRD §5.4, C-ATTN-11, C-API-75,
 * C-API-76).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { type ClaudeSessionApi, startClaude } from "../../src/index.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { answerFirstLaunch, firstLaunch } from "./claude-first-launch.ts";
import { cleanup, makeProject, skipIf, skipReason, skipTurns, waitFor } from "./helpers.ts";
import { recordPty } from "./pty-record.ts";
import { awaitStartupBlock, watchBackstop } from "./unrecognized-startup.ts";

/** The host's backstop: past the readiness deadline, well short of the 60-second default. */
const readinessBackstopMs = 15_000;

test("C-E2E-30 Claude's first-launch screens block the session, and raw keys answer them", {
  skip: skipIf(skipReason("claude"), skipTurns),
  timeout: 240_000,
}, async () => {
  const project = makeProject("claude");
  const launch = firstLaunch();
  const record = recordPty();
  let session: ClaudeSessionApi | undefined;
  try {
    session = await startClaude({
      cwd: project.cwd,
      stateDir: project.stateDir,
      autotrust: true,
      env: launch.env,
    });
    const active = session;
    const sent = active.sendMessage("Reply with the single word PONG and nothing else.");
    const { observed, report } = await awaitStartupBlock(active, record, sent, {
      label: "claude-unrecognized-startup",
      screen: "Choose the text style",
    });
    assert.ok(report.text.includes("Choose the text style"), "the report holds the picker");

    const reports = () =>
      observed.activities.filter((event) => event.kind === "unrecognized_startup");
    assert.equal(reports().length, 1, "the picker was reported once");
    const pressed = await answerFirstLaunch(active);
    assert.deepEqual(
      pressed.slice(0, 2),
      ["\r", "\r"],
      "the picker and the security notes were answered",
    );
    await sent;
    await waitFor(
      () =>
        observed.activities.some(
          (event) => event.kind === "assistant_message" && /PONG/u.test(event.text ?? ""),
        ) || undefined,
      "Claude's answer",
    );
    const submitted = observed.hooks.filter((hook) => hook.hook_event_name === "UserPromptSubmit");
    assert.equal(submitted.length, 1, "the queued message was submitted once");
    assert.ok(
      observed.statuses.some(({ status }) => status === "ready"),
      "the session reached ready",
    );
  } finally {
    const stopped = await cleanup(session);
    resetRuntimeSeamsForTests();
    // A Claude whose stop was not confirmed may still write to its config dir.
    if (stopped) launch.dispose();
    else launch.keep();
  }
});

test("C-E2E-30 a host's backstop warns on time over Claude's picker, and writes nothing", {
  skip: skipIf(skipReason("claude")),
}, async () => {
  const project = makeProject("claude");
  const launch = firstLaunch();
  const record = recordPty();
  let session: ClaudeSessionApi | undefined;
  try {
    session = await startClaude({
      cwd: project.cwd,
      stateDir: project.stateDir,
      autotrust: true,
      env: launch.env,
      readinessBackstopMs,
    });
    const active = session;
    const backstopOnTime = watchBackstop(active, record, readinessBackstopMs);
    const sent = active.sendMessage("Reply with the single word PONG and nothing else.");
    const { observed, outcome, input, report } = await awaitStartupBlock(active, record, sent, {
      label: "claude-unrecognized-startup",
      screen: "Choose the text style",
    });
    assert.ok(report.text.includes("Choose the text style"), "the report holds the picker");
    await backstopOnTime();
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    assert.equal(active.status, "blocked");
    assert.ok(active.terminal.snapshot().text.includes("Choose the text style"));
    assert.equal(outcome.current, "pending", "the queued message is still held");
    assert.deepEqual(input(), [], "nothing was written to the picker");
    const reports = observed.activities.flatMap((event) =>
      event.kind === "unrecognized_startup" ? [event.label] : [],
    );
    assert.deepEqual(reports, ["initial_ready_deadline", "initial_ready_backstop"]);
  } finally {
    const stopped = await cleanup(session);
    resetRuntimeSeamsForTests();
    if (stopped) launch.dispose();
    else launch.keep();
  }
});

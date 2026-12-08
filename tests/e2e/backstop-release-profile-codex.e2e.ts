/**
 * Real Codex 0.174.0 behind a zsh login profile that writes the handoff marker's OSC without the
 * launch's nonce, then asks a question on its terminal and reads the answer for 25 seconds: the
 * readiness backstop falls on that question, 10 seconds after the first frame, and writes
 * nothing of a message queued at start, so the profile reads an empty answer. Codex then starts,
 * and the message is submitted once. Implements C-E2E-43 (PRD §4.2, §5.3, C-PTY-10, C-API-76).
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { currentPtyFactory, setPtyFactoryForTests } from "../../src/runtime/seams.ts";
import { shellQuote } from "../../src/runtime/shell.ts";
import { releaseTurns } from "./backstop-release.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import { notZsh, useExportingZdotdir } from "./exporting-zdotdir.ts";
import {
  codexAuthMissing,
  makeProject,
  skipIf,
  skipReason,
  skipTurns,
  waitFor,
} from "./helpers.ts";
import { installedCodexBinary, pinCodexBinary } from "./pinned/codex.ts";
import { sandboxedCodexHome } from "./scratch.ts";
import { isTerminalProtocolReply } from "./terminal-protocol-reply.ts";

const version = "0.174.0";
const binary = installedCodexBinary(version);
const CODEX_CONFIG =
  'model = "gpt-6-luna"\nmodel_reasoning_effort = "low"\ncheck_for_update_on_startup = false\n';
const backstopMs = 10_000;
const readSeconds = 25;
const ONE = "Reply exactly: ONE. Do not use tools.";
/** A nonce no launch generated, as a startup file could write it. */
const forgedNonce = "0123456789abcdef0123456789abcdef";

/**
 * Only a session's launch reads a terminal; the probes have none and set no session id. Before
 * it asks, the profile writes the handoff marker's OSC as earlier releases wrote it, with no
 * nonce, and with a nonce of its own: neither is the launch's handoff (C-PTY-10).
 */
function profileQuestion(answerPath: string): string {
  return [
    `if [[ -t 0 && -n "\${ELWOOD_SESSION_ID-}" ]]; then`,
    `  print -n '\\e]7766;elwood-launch\\a\\e]7766;elwood-launch;${forgedNonce}\\a'`,
    "  print -n 'Run the nightly cleanup before this shell starts? [y/N] '",
    `  read -t ${readSeconds} -r elwood_e2e_answer`,
    `  print -r -- "\${elwood_e2e_answer-}" > ${shellQuote(answerPath)}`,
    "fi",
  ].join("\n");
}

/** Records the keys Elwood writes to the pinned Codex's PTY, other than terminal replies. */
function recordKeys(): string[] {
  const keys: string[] = [];
  const pinned = currentPtyFactory();
  setPtyFactoryForTests((options) => {
    const pty = pinned(options);
    return {
      ...pty,
      write(data) {
        const text = Buffer.from(data).toString("utf8");
        if (!isTerminalProtocolReply(text)) keys.push(text);
        pty.write(data);
      },
    };
  });
  return keys;
}

test(`C-E2E-43 real Codex ${version}: a login profile's question at the backstop gets none of the held input`, {
  skip: skipIf(
    skipReason("codex"),
    skipTurns,
    codexAuthMissing(),
    notZsh,
    binary === undefined && `requires the installed standalone Codex ${version}`,
  ),
  timeout: 240_000,
}, async (t) => {
  if (binary === undefined) throw new Error(`Codex ${version} is not installed.`);
  t.after(pinCodexBinary(binary));
  const keys = recordKeys();
  const project = makeProject("codex");
  const sandbox = sandboxedCodexHome(project, CODEX_CONFIG);
  const answerPath = join(project.cwd, "zdotdir", "answer");
  t.after(useExportingZdotdir(project.cwd, profileQuestion(answerPath)));
  const launches = codexLaunches();
  const { turns, hooks } = releaseTurns();
  let session: CodexSessionApi | undefined;
  await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
    const started = await launches.track(
      startCodex({
        cwd: project.cwd,
        stateDir: project.stateDir,
        sandbox: "read-only",
        approvalPolicy: "never",
        autotrust: true,
        readinessBackstopMs: backstopMs,
        hooks,
      }),
    );
    session = started;
    let backstopFell = false;
    started.on("warning", ({ code }) => {
      backstopFell ||= code === "initial_ready_backstop";
    });
    const queued = started.sendMessage(ONE);
    // A failed run tears the session down with this send still queued.
    queued.catch(() => {});
    await waitFor(() => backstopFell || undefined, "the backstop", backstopMs + 10_000);
    // Give a release that fell on the question the time to write into it.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    assert.equal(existsSync(answerPath), false, "the profile's question was answered early");
    assert.deepEqual(keys, [], "Elwood wrote into the profile's question");
    assert.equal(started.status, "blocked");
    const answer = await waitFor(
      () => (existsSync(answerPath) ? readFileSync(answerPath, "utf8") : undefined),
      "the profile's answer",
      readSeconds * 1_000 + 10_000,
    );
    assert.equal(answer, "\n", "the profile read an answer Elwood wrote");
    await queued;
    await waitFor(() => turns.stops >= 1 || undefined, "ONE answered", 90_000);
    assert.deepEqual(
      turns.prompts.map(({ prompt }) => prompt),
      [ONE],
    );
  });
});

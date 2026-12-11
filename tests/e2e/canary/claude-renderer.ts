/** Verify Claude fullscreen crash recovery in a private, version-pinned canary (C-E2E-23). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The worker runs these native assertions inside its Node test.
import assert from "node:assert/strict";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { spawn } from "node-pty";
import { isRecord } from "../../../src/core/predicates.ts";
import type { ClaudeSessionApi, ElwoodScreen } from "../../../src/index.ts";
import { startClaude } from "../../../src/index.ts";
import { recordCredentialVariables, recordedVariables } from "../claude-credential-hook.ts";
import { parseGlobalConfig, privateGlobalConfig } from "../claude-global-config.ts";
import { defaultClaudeConfigDir, keepClaudeHomes } from "../claude-home.ts";
import { anthropicCredentialVariables } from "../claude-login.ts";
import { cleanup, makeProject, waitFor } from "../helpers.ts";
import type { CodeMode } from "../survey/claude-survey.ts";
import { runThenStop } from "../survey/run.ts";
import { rendererProfile } from "./claude-renderer-profile.ts";

const globalConfig = join(defaultClaudeConfigDir, ".claude.json");
/** Allow the SessionStart hook to finish writing its credential-variable names. */
const credentialRecordWaitMs = 30_000;
/** From launch to Claude's ready composer, as elsewhere in the suite. */
const readyTimeoutMs = 120_000;
/** Claude can still be switching buffers just after `ready`. */
const rendererTimeoutMs = 20_000;
/** How long a buffer must hold to count as the one Claude settled on. */
const rendererHoldMs = 2_000;
const rendererPollMs = 250;
function readConfig(): Record<string, unknown> {
  return parseGlobalConfig(readFileSync(globalConfig, "utf8"), globalConfig);
}

/** The PIDs of the fullscreen launches the private config still records. */
function recordedLaunches(): readonly string[] {
  const pending = readConfig()["fullscreenBootPending"];
  return isRecord(pending) ? Object.keys(pending) : [];
}

function writeConfig(text: string): void {
  writeFileSync(globalConfig, text, { mode: 0o600 });
}

/**
 * Spawns Claude itself in a trusted project, waits for it to record its fullscreen launch, and
 * SIGKILLs it, so its exit handlers never clear the record. Claude records the launch as it
 * starts, and marks it healthy only 10 s after its first frame.
 */
async function leaveLaunchRecord(
  binary: string,
  codeMode: "0" | "1",
  unconfirmed: () => void,
): Promise<void> {
  const cwd = realpathSync(makeProject("claude").cwd);
  const config = readConfig();
  const projects = { [cwd]: { hasTrustDialogAccepted: true } };
  writeConfig(JSON.stringify({ ...config, projects }));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: codeMode,
  };
  delete env["CLAUDE_CODE_NO_FLICKER"];
  for (const key of anthropicCredentialVariables) delete env[key];
  const evidence = join(cwd, "crashed.pid");
  const supervisor = fileURLToPath(new URL("./claude-crash-group.ts", import.meta.url));
  const group = spawn(process.execPath, [supervisor, binary, globalConfig, evidence], {
    cols: 120,
    rows: 30,
    cwd,
    env,
  });
  let exited: { signal?: number } | undefined;
  group.onExit((status) => {
    exited = status;
  });
  try {
    // Give the supervisor's 30 s watchdog time to stop its group and report its own exit.
    const status = await waitFor(() => exited, "renderer group exited", 45_000);
    assert.equal(status.signal, constants.signals.SIGKILL, "the supervisor killed its group");
  } catch (error) {
    unconfirmed();
    throw error;
  }
  const pid = readFileSync(evidence, "utf8");
  assert.deepEqual(recordedLaunches(), [pid], "the crashed child left its own launch record");
}

/** Require the expected buffer to hold through a full observation window. */
async function settledBuffer(
  session: ClaudeSessionApi,
  expected: ElwoodScreen["buffer"],
): Promise<ElwoodScreen["buffer"]> {
  const deadline = Date.now() + rendererTimeoutMs;
  const timedOut = () => new Error(`Claude did not hold its ${expected} buffer`);
  const expiry = Promise.withResolvers<never>();
  const timer = setTimeout(() => expiry.reject(timedOut()), rendererTimeoutMs);
  let heldSince: number | undefined;
  try {
    for (;;) {
      const { buffer } = await Promise.race([session.readScreen(), expiry.promise]);
      const now = Date.now();
      if (now >= deadline) throw timedOut();
      heldSince = buffer === expected ? (heldSince ?? now) : undefined;
      if (heldSince !== undefined && now - heldSince >= rendererHoldMs) return buffer;
      await Promise.race([delay(rendererPollMs), expiry.promise]);
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Starts Claude with its default renderer, returns the buffer it settles on, and stops it.
 * The launch shell unsets `CLAUDE_CODE_NO_FLICKER` after the developer's startup files run,
 * since either value of it picks a renderer and skips the crash check.
 */
async function startedBuffer(
  expected: ElwoodScreen["buffer"],
  unconfirmed: () => void,
): Promise<ElwoodScreen["buffer"]> {
  const project = makeProject("claude");
  const record = recordCredentialVariables(project.cwd);
  const session = await startClaude({ ...project, autotrust: true });
  return runThenStop(
    async () => {
      await session.waitForStatus((status) => status === "ready", readyTimeoutMs);
      const variables = await waitFor(
        () => recordedVariables(record),
        "Claude credential hook",
        credentialRecordWaitMs,
      );
      assert.deepEqual(variables, [], "Claude received an Anthropic credential variable");
      const buffer = await settledBuffer(session, expected);
      await session.stop();
      return buffer;
    },
    () => cleanup(session),
    unconfirmed,
  );
}

/** Compare the two renderers against a genuine pending-launch record in this worker's private home.
 *  The canary's pin remains installed through all three launches.
 */
export async function verifyClaudeRenderer(binary: string, mode: CodeMode): Promise<void> {
  assert.equal(
    process.env["CLAUDE_CONFIG_DIR"],
    defaultClaudeConfigDir,
    "the renderer proof requires the private Claude home",
  );
  const codeMode = mode === "on" ? "1" : "0";
  const original = readFileSync(globalConfig, "utf8");
  using restoration = new DisposableStack();
  let confirmed = true;
  const unconfirmed = () => {
    confirmed = false;
    keepClaudeHomes();
  };
  const profile = rendererProfile(makeProject("claude").cwd, codeMode);
  restoration.defer(profile.restore);
  restoration.defer(() => {
    // An unconfirmed child may still write this config. Its failed worker owns the private home.
    if (confirmed) writeConfig(original);
  });
  // A quick survey teardown may leave its own crash record. Recreate the normal private-copy
  // boundary so the comparison observes only the process this proof kills.
  writeConfig(privateGlobalConfig(parseGlobalConfig(original, globalConfig)));
  await leaveLaunchRecord(binary, codeMode, unconfirmed);
  const leftover = readFileSync(globalConfig, "utf8");
  assert.equal(recordedLaunches().length, 1, "the killed launch stays recorded");

  writeConfig(privateGlobalConfig(parseGlobalConfig(leftover, globalConfig)));
  assert.equal(
    await startedBuffer("alternate", unconfirmed),
    "alternate",
    "the private copy keeps fullscreen",
  );
  assert.ok(profile.ran(), "the launch profile exported the two credential markers");
  assert.equal(readConfig()["fullscreenBootStrikes"], undefined, "no strike counted");

  writeConfig(leftover);
  assert.equal(
    await startedBuffer("normal", unconfirmed),
    "normal",
    "the raw config costs a strike",
  );
  const strikes = readConfig()["fullscreenBootStrikes"];
  assert.ok(isRecord(strikes) && strikes["count"] === 1, "Claude counted one strike");
}

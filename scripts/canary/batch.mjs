/** Run the PRD §12 signal canary. A worker owns its CLI home, scratch project and Elwood state. */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { canaryCases } from "../../tests/e2e/canary/cases.ts";
import { CanaryInstallError, install } from "./install.mjs";
import { failureStages } from "./stages.ts";

// Allow the longest 360-second survey scenario to finish and release its PTY.
const WORKER_TEST_TIMEOUT_MS = 400_000;
// Codex resume can spend 420 seconds on persona, readiness and turns before launch/cleanup overhead.
const CODEX_RESUME_TIMEOUT_MS = 480_000;
// CI shards share each runner's CPU and file descriptors across these real CLI processes.
const MAX_CONCURRENT_WORKERS = 6;

function selection() {
  const str = { type: "string" };
  const { values } = parseArgs({ options: { agent: str, case: str, shard: str } });
  const cases = canaryCases.filter(
    ({ id, agent }) =>
      (!values.case || id === values.case) && (!values.agent || agent === values.agent),
  );
  if (!values.shard) return cases;
  const shard = /^([1-9]\d*)\/([1-9]\d*)$/u.exec(values.shard);
  if (!shard || Number(shard[1]) > Number(shard[2])) return [];
  return cases.filter((_, i) => i % Number(shard[2]) === Number(shard[1]) - 1);
}

function worker({ id, agent }, { version, binary }, empty) {
  // Start from a small environment. The child only needs its own auth source to seed its private
  // homes. In particular it cannot inherit workflow commands, the webhook or survey output paths.
  const env = {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    USER: process.env.USER,
    LOGNAME: process.env.LOGNAME,
    SHELL: process.env.SHELL,
    LANG: process.env.LANG ?? "en_US.UTF-8",
    TERM: "xterm-256color",
    CLAUDE_CONFIG_DIR: agent === "claude" ? process.env.CLAUDE_CONFIG_DIR : empty,
    CLAUDE_CODE_OAUTH_TOKEN: agent === "claude" ? process.env.CLAUDE_CODE_OAUTH_TOKEN : undefined,
    CODEX_HOME: agent === "codex" ? process.env.CODEX_HOME : empty,
    ELWOOD_E2E_REQUIRE: "1",
    ELWOOD_CANARY_CASE: id,
    ELWOOD_CANARY_VERSION: version,
    ELWOOD_CANARY_BINARY: binary,
  };
  const timeout = id === "codex/resume" ? CODEX_RESUME_TIMEOUT_MS : WORKER_TEST_TIMEOUT_MS;
  const child = spawn(
    process.execPath,
    [
      "--no-warnings",
      // After a trust or fullscreen check reports a failed stop, its live PTY must not hold the
      // worker open. The supervisor sweeps the failed batch's private processes.
      ...(["claude/startup-trust/off", "claude/plain-turn/off"].includes(id)
        ? ["--test-force-exit"]
        : []),
      `--test-timeout=${timeout}`,
      "--test-reporter=./scripts/canary/result.mjs",
      "--test",
      "tests/e2e/canary/worker.ts",
    ],
    { env, stdio: "ignore" },
  );
  return new Promise((resolve) => {
    child.once("error", () => resolve("worker startup or teardown"));
    child.once("close", (code) =>
      resolve(code === 0 ? undefined : (failureStages[code] ?? "worker startup or teardown")),
    );
  });
}

async function run(cases, root) {
  const empty = join(root, "empty");
  mkdirSync(empty, { mode: 0o700 });
  const installs = new Map();
  const agents = new Set(cases.map(({ agent }) => agent));
  let failed = false;
  await Promise.all(
    [...agents].map(async (agent) => {
      try {
        const cli = await install(agent, root);
        process.stdout.write(`${agent} ${cli.version}\n`);
        installs.set(agent, cli);
      } catch (error) {
        const reason = error instanceof CanaryInstallError ? error.message : "setup failed";
        process.stderr.write(`FAIL ${agent} CLI installation or version check (${reason})\n`);
        failed = true;
      }
    }),
  );

  const pending = cases.filter(({ agent }) => installs.has(agent)).values();
  async function next() {
    for (const item of pending) {
      const failure = await worker(item, installs.get(item.agent), empty);
      if (failure) {
        failed = true;
        process.stdout.write(`FAIL ${item.id} (${failure})\n`);
      } else {
        process.stdout.write(`PASS ${item.id}\n`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(cases.length, MAX_CONCURRENT_WORKERS) }, next));
  return !failed;
}

try {
  const cases = selection();
  if (!cases.length) throw new Error("No matching canary case.");
  if (!(await run(cases, tmpdir()))) process.exitCode = 1;
} catch {
  process.stderr.write(
    "Canary could not start. Check the case, agent, shard and temp directory.\n",
  );
  process.exitCode = 1;
}

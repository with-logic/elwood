/** Exercise the e2e home bootstrap in an isolated process with fixture credentials (C-E2E-04/22/23/24). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The parent Vitest case checks this worker's result.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ElwoodError, startClaude } from "../../src/index.ts";
import { homeGuardStoppedReason } from "../../src/runtime/home-guard/index.ts";
import { runProbe } from "../../src/runtime/probe/index.ts";
import {
  setCommandRunnerForTests,
  setPlatformForTests,
  setPtyFactoryForTests,
} from "../../src/runtime/seams.ts";
import { loginShellCommand, shellQuote } from "../../src/runtime/shell.ts";
import { defaultClaudeConfigDir, defaultClaudeTempDir } from "../e2e/claude-home.ts";
import { anthropicCredentialVariables } from "../e2e/claude-login.ts";
import { defaultCodexHome } from "../e2e/codex-home.ts";
import { prefixShellArgument } from "../e2e/prefix-shell-argument.ts";
import { seedCodexHome } from "../e2e/scratch.ts";
import { scratchOwnerMarkerName } from "../e2e/scratch-ownership/layout.ts";

const cwd = process.cwd();
const profile = join(cwd, "profile");
// Bash reads exactly this startup file. The test never sources host login files.
const shellArgs = (script: string) => ["--noprofile", "--rcfile", profile, "-i", "-c", script];

if (process.env["HOME_TEST_SCENARIO"] === "redirect") {
  const elsewhere = join(cwd, "elsewhere");
  mkdirSync(elsewhere);
  writeFileSync(
    profile,
    `export CLAUDE_CONFIG_DIR=${shellQuote(elsewhere)}\nexport PATH=${shellQuote(cwd)}:"$PATH"\n`,
  );
  writeFileSync(
    join(cwd, "claude"),
    '#!/bin/sh\n: > "$CLAUDE_CONFIG_DIR/ran"\ntouch claude-ran\nexit 1\n',
    { mode: 0o700 },
  );
  const shell = join(cwd, "fixture-shell");
  writeFileSync(
    shell,
    `#!/bin/sh\nexec /bin/bash --noprofile --rcfile ${shellQuote(profile)} -i -c "$4"\n`,
    { mode: 0o700 },
  );
  setPlatformForTests("darwin");
  setCommandRunnerForTests((_shell, args, options) => runProbe(shell, args, options));
  setPtyFactoryForTests(() => {
    throw new Error("Home guard admitted the Claude PTY");
  });
  await assert.rejects(
    startClaude({ cwd, stateDir: join(cwd, "state"), autotrust: true }),
    (error: unknown) => {
      assert.ok(error instanceof ElwoodError, String(error));
      assert.equal(error.code, "claude_start_failed");
      assert.deepEqual(error.details, {
        stderr: "",
        cause: homeGuardStoppedReason,
        phase: "login_shell",
      });
      return true;
    },
  );
} else {
  const text = (dir: string, name: string) => readFileSync(join(dir, name), "utf8");
  assert.deepEqual(
    readdirSync(defaultCodexHome).sort(),
    [scratchOwnerMarkerName, "auth.json"].sort(),
  );
  assert.equal(text(defaultCodexHome, "auth.json"), '{"fixture":"codex login"}');
  for (const name of [scratchOwnerMarkerName, "auth.json"])
    assert.equal(statSync(join(defaultCodexHome, name)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(text(defaultClaudeConfigDir, ".credentials.json")), {
    claudeAiOauth: { accessToken: "access", expiresAt: 1, scopes: ["user:inference"] },
  });
  assert.equal(statSync(join(defaultClaudeConfigDir, ".credentials.json")).mode & 0o777, 0o600);
  for (const credential of [undefined, ...anthropicCredentialVariables]) {
    writeFileSync(profile, credential ? `export ${credential}=fixture-value\n` : "");
    const script = [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Shell parameter tests observe unset variables.
      '[ -z "${ANTHROPIC_API_KEY+x}${ANTHROPIC_AUTH_TOKEN+x}" ]',
      'printf "private project" > "$CLAUDE_CONFIG_DIR/project-marker"',
      'printf "private temp" > "$CLAUDE_CODE_TMPDIR/project-marker"',
      'printf "private trust" > "$CODEX_HOME/config.toml"',
    ].join(" && ");
    const unset = `unset ${anthropicCredentialVariables.join(" ")} || exit 1`;
    const prefix = credential ? `[ "$${credential}" = fixture-value ] || exit 1; ${unset}` : unset;
    const args = prefixShellArgument(loginShellCommand(script), prefix);
    execFileSync("/bin/bash", shellArgs(args[3]!), { stdio: "pipe" });
  }
  assert.equal(text(defaultClaudeConfigDir, "project-marker"), "private project");
  assert.equal(text(defaultClaudeTempDir, "project-marker"), "private temp");
  assert.equal(text(defaultCodexHome, "config.toml"), "private trust");
  const custom = join(cwd, "nested", "custom-home");
  assert.equal(seedCodexHome(custom, 'model = "test-model"\n'), join(custom, "config.toml"));
}

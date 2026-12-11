/** C-CLI-21/25 exercise detection and foreground terminal ownership at the compiled entrypoint. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node-pty";
import { expect, test } from "vitest";
import { type CliAgent, cliAgents } from "../../../src/cli/types.ts";
import { tempDir } from "../../helpers/tmp.ts";
import { invoke } from "./invoke.ts";

const entry = fileURLToPath(new URL("../../../dist/cli/entry.js", import.meta.url));
const preload = fileURLToPath(new URL("./shell-preload.mjs", import.meta.url));
const nativeComposers = {
  claude: {
    frame: "claude-2.1.345/model-picker/short-pane-closed-10.txt",
    composer: "❯",
    exitStatus: 0,
  },
  codex: {
    frame: "codex-0.175.0/model-picker/narrow-confirmed.txt",
    composer: "› Ask Codex to do anything",
    exitStatus: 17,
  },
} satisfies Record<CliAgent, { frame: string; composer: string; exitStatus: number }>;

function shellFixture() {
  const root = tempDir();
  const bin = join(root, "bin");
  mkdirSync(bin);
  // Only the login shell sees bin. It accepts the same interactive-login flags as a user's shell.
  writeFileSync(
    join(root, "login-shell"),
    `#!/bin/sh
[ "$1" = -l ] && [ "$2" = -i ] && [ "$3" = -c ] || exit 64
export PATH="$PWD/bin"
exec /bin/sh -c "$4"
`,
    { mode: 0o700 },
  );
  const env = { HOME: root, CODEX_HOME: root, CLAUDE_CONFIG_DIR: root, PATH: "/usr/bin:/bin" };
  return { root, bin, env };
}

test("C-CLI-21 compiled auto-detection uses login-shell order and never launches an agent", () => {
  const { root, bin, env } = shellFixture();
  const args = ["config", "effective", "--no-defaults"];
  const missing = invoke(root, args, { preload, env, expectedStatus: 2 });
  expect(missing.stderr).toMatch(/neither `claude` nor `codex` resolves/iu);
  for (const agent of cliAgents.toReversed()) {
    writeFileSync(join(bin, agent), '#!/bin/sh\n: > "$HOME/launched"\n', { mode: 0o700 });
    const result = invoke(root, args, { preload, env });
    const document: unknown = JSON.parse(result.stdout);
    expect(document).toMatchObject({
      type: "effective-settings",
      settings: { agent: { value: agent, source: "auto-detected" } },
    });
    expect(existsSync(join(root, "launched"))).toBe(false);
  }
});

test.each(
  cliAgents,
)("C-CLI-25 %s runs on the foreground terminal and owns its exit status", async (agent) => {
  const { root, bin, env } = shellFixture();
  const { frame, composer, exitStatus } = nativeComposers[agent];
  const framePath = fileURLToPath(new URL(`../../fixtures/${frame}`, import.meta.url));
  writeFileSync(
    join(bin, agent),
    `#!/bin/sh
[ -t 0 ] && [ -t 1 ] && [ -t 2 ] || exit 70
/bin/cat "$FRAME"
IFS= read -r answer && [ "$answer" = "/exit" ] || exit 71
exit ${exitStatus}
`,
    { mode: 0o700 },
  );
  const state = join(root, "state");
  const pty = spawn(
    process.execPath,
    [
      "--no-warnings",
      "--import",
      preload,
      entry,
      "interactive",
      `--agent=${agent}`,
      "--no-defaults",
      `--state-dir=${state}`,
      "-C",
      root,
    ],
    { name: "xterm-256color", cols: 120, rows: 40, cwd: root, env: { ...env, FRAME: framePath } },
  );
  let output = "";
  let answered = false;
  const exited = new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      pty.kill();
      reject(new Error(`Foreground ${agent} timed out: ${output}`));
    }, 10_000);
    pty.onData((chunk) => {
      output += chunk;
      if (!answered && output.includes(composer)) {
        answered = true;
        pty.write("/exit\r");
      }
    });
    pty.onExit(({ exitCode }) => {
      clearTimeout(timer);
      resolve(exitCode);
    });
  });
  expect(await exited, output).toBe(exitStatus);
  expect(answered).toBe(true);
  expect(existsSync(join(state, "sessions"))).toBe(false);
});

test("C-CLI-25 interactive rejects piped stdin", () => {
  const { root, env } = shellFixture();
  const result = invoke(root, ["interactive", "--agent=codex", "--no-defaults"], {
    preload,
    env,
    expectedStatus: 2,
  });
  expect(result.stderr).toContain("interactive requires terminal stdin and stdout");
});

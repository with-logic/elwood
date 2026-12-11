/** Run Codex's launch script in a private login shell, then drive its public session on the fake PTY (C-CODEX-24). */
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shellQuote } from "../../src/core/shell.ts";
import { startCodex } from "../../src/index.ts";
import { nodePtyFactory } from "../../src/pty/node.ts";
import { currentPtyFactory, setPtyFactoryForTests } from "../../src/runtime/seams.ts";
import { codexHomeReportPath } from "../helpers/codex-home.ts";
import { handoffStep } from "../helpers/launch-handoff.ts";
import { loginShells } from "../helpers/login-shells.ts";
import { installFakes, ptys, tempDir } from "./helpers.ts";
import { becomeReadyFor, trackModelSession, until } from "./session-models-helpers.ts";

const shellTimeoutMs = 3_000;

/** Keep the PTY and original guarded login arguments. The owner can time out and reap its
 * child without signaling a PID from node-pty after that PID might have been reused. */
function boundedShell(home: string, shell: string): string {
  const wrapper = join(home, "bounded-login-shell");
  const supervise = `const [shell, ...args] = process.argv.slice(1);
const child = require("node:child_process").spawnSync(shell, args, {
  stdio: "inherit", timeout: ${shellTimeoutMs}, killSignal: "SIGKILL",
});
process.exitCode = child.error?.code === "ETIMEDOUT" ? 124 : (child.status ?? 1);`;
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} --input-type=commonjs -e ${shellQuote(supervise)} -- ${shellQuote(shell)} "$@"\n`,
    { mode: 0o700 },
  );
  return wrapper;
}

/**
 * Only the session's PTY has both a terminal and ELWOOD_SESSION_ID. The stand-in records
 * the physical home it inherits, independently of the report Elwood reads.
 */
export function sessionsUnderProfile(
  sessionCodexHomeShellExpression: string,
  detachedHome: string,
) {
  const home = tempDir();
  const profile = `if [ -t 0 ] && [ -n "$ELWOOD_SESSION_ID" ]; then
  export CODEX_HOME=${sessionCodexHomeShellExpression}
else
  export CODEX_HOME=${shellQuote(detachedHome)}
fi\n`;
  writeFileSync(join(home, ".zprofile"), profile);
  writeFileSync(join(home, ".bash_profile"), profile);
  const shell = loginShells[0];
  if (!shell) throw new Error("A login shell is required");
  writeFileSync(join(home, "codex"), '#!/bin/sh\ncd -P "$CODEX_HOME" && pwd -P\n', {
    mode: 0o700,
  });
  const env = { HOME: home, ZDOTDIR: home, PATH: `${home}:/usr/bin:/bin`, TERM: "xterm-256color" };

  const detached = spawnSync(shell, ["-l", "-i", "-c", 'printf %s "$CODEX_HOME"'], {
    env,
    cwd: home,
    encoding: "utf8",
    timeout: shellTimeoutMs,
    killSignal: "SIGKILL",
  });
  if (detached.error) throw detached.error;
  if (detached.status !== 0 || detached.stdout !== detachedHome)
    throw new Error("The detached shell did not select its own home");

  installFakes();
  const fakePty = currentPtyFactory();
  const boundedLogin = boundedShell(home, shell);
  const launches = new Map<string, Promise<number | null>>();
  setPtyFactoryForTests((options) => {
    const fake = fakePty(options);
    const script = options.args.at(-1) ?? "";
    const handoff = handoffStep.exec(script);
    const report = codexHomeReportPath(options.args);
    if (!(handoff && report)) throw new Error("Missing Codex launch handoff or home report");
    // The real shell must supply the report; discard FakePty's default environment report.
    rmSync(report);
    const receipt = join(options.cwd, "shell-selected-home");
    const command = `${script.slice(0, handoff.index + handoff[0].length)}codex > ${shellQuote(receipt)}`;
    const child = nodePtyFactory({
      ...options,
      command: boundedLogin,
      args: [...options.args.slice(0, -1), command],
      env: {
        ...env,
        CODEX_HOME: options.env["CODEX_HOME"],
        ELWOOD_SESSION_ID: options.env["ELWOOD_SESSION_ID"],
      },
    });
    launches.set(
      options.cwd,
      new Promise((resolve) => {
        const timeout = setTimeout(() => resolve(null), shellTimeoutMs + 1_000);
        child.onExit(({ exitCode }) => {
          clearTimeout(timeout);
          resolve(exitCode);
        });
      }),
    );
    return fake;
  });
  return async (cwd: string) => {
    const stateDir = tempDir();
    const session = trackModelSession(await startCodex({ cwd, stateDir }));
    const index = ptys.findIndex(
      (pty) => pty.options.env["ELWOOD_SESSION_ID"] === session.elwoodSessionId,
    );
    const { options } = ptys[index]!;
    const status = await launches.get(options.cwd);
    if (status === null) throw new Error("Timed out waiting for the PTY exit event");
    if (status === 124) throw new Error("Login-shell stand-in timed out");
    if (status !== 0) throw new Error(`Login-shell stand-in exited with ${status}`);
    await becomeReadyFor(session.elwoodSessionId, options.cwd, { ptyIndex: index, stateDir });
    await until(() => session.status === "ready");
    return {
      session,
      index,
      selected: readFileSync(join(cwd, "shell-selected-home"), "utf8").trimEnd(),
    };
  };
}

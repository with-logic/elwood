/** Native Claude with a private home and a loopback-only provider (PRD §12). */
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { dirname, join } from "node:path";
import { type ClaudeSessionApi, startClaude } from "../../src/index.ts";
import { nodePtyFactory } from "../../src/pty/node.ts";
import type { PtyProcess } from "../../src/pty/types.ts";
import { homeGuardHomesKey } from "../../src/runtime/home-guard/index.ts";
import {
  resetRuntimeSeamsForTests,
  setCommandRunnerForTests,
  setPtyFactoryForTests,
} from "../../src/runtime/seams.ts";
import { shellQuote } from "../../src/runtime/shell.ts";
import {
  resetSocketHomeRootForTests,
  setSocketHomeRootForTests,
} from "../../src/state/socket-home.ts";
import { localGatewayMarker } from "./claude-quota-loopback.ts";
import { registerPrivateHome } from "./home-guard.ts";
import { prefixShellArgument } from "./prefix-shell-argument.ts";
import { waitFor } from "./wait-for.ts";

type Options = {
  readonly binary: string;
  readonly release: string;
  readonly allowOtherVersion?: boolean;
};

/** The caller owns one native fixture at a time. Close it before starting another. */
export async function openClaudeLoopback(gateway: Server, options: Options) {
  const seatbelt = "/usr/bin/sandbox-exec";
  if (process.platform !== "darwin" || !existsSync(seatbelt))
    throw new Error("macOS sandbox-exec is required for loopback isolation");
  if (!existsSync(options.binary)) throw new Error(`Claude ${options.release} is required`);
  const root = realpathSync(mkdtempSync("/tmp/ew-loopback-"));
  const home = join(root, "home");
  const cwd = join(root, "project");
  const stateDir = join(root, "state");
  const bin = join(root, "bin");
  let releaseHome: (() => void) | undefined;
  let session: ClaudeSessionApi | undefined;
  let pty: PtyProcess | undefined;
  let ptyClosed = false;
  const close = async () => {
    try {
      await session?.teardown().catch(() => session?.kill());
      if (pty && !ptyClosed) {
        pty.kill("SIGKILL");
        await waitFor(() => ptyClosed || undefined, "the isolated Claude process to exit", 5_000);
      }
    } finally {
      gateway.closeAllConnections();
      await new Promise<void>((resolve) => gateway.close(() => resolve()));
      resetRuntimeSeamsForTests();
      resetSocketHomeRootForTests();
      releaseHome?.();
      rmSync(root, { recursive: true, force: true });
    }
  };
  try {
    for (const dir of [home, cwd, stateDir, bin]) mkdirSync(dir, { mode: 0o700 });
    releaseHome = registerPrivateHome(home);
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({
        theme: "dark",
        hasCompletedOnboarding: true,
        lastOnboardingVersion: options.release,
        projects: { [cwd]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
      }),
      { mode: 0o600 },
    );
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    const address = gateway.address();
    if (!address || typeof address === "string") throw new Error("Expected a loopback TCP address");
    const jail = `(version 1) (allow default) (deny network*) (allow network-outbound (remote ip "localhost:${address.port}") (remote unix-socket (subpath ${JSON.stringify(root)})))`;
    writeFileSync(
      join(bin, "claude"),
      `#!/bin/sh\nexec ${shellQuote(seatbelt)} -p ${shellQuote(jail)} ${shellQuote(options.binary)} "$@"\n`,
      { mode: 0o700 },
    );
    const executablePath = `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`;
    const env = {
      HOME: home,
      CLAUDE_CONFIG_DIR: home,
      CLAUDE_CODE_TMPDIR: home,
      CODEX_HOME: home,
      [homeGuardHomesKey]: process.env[homeGuardHomesKey],
      ZDOTDIR: home,
      PATH: executablePath,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`,
      ANTHROPIC_AUTH_TOKEN: localGatewayMarker(),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_CODE_MAX_RETRIES: "0",
      DISABLE_AUTOUPDATER: "1",
    };
    setSocketHomeRootForTests(root);
    setCommandRunnerForTests(() => {
      const version = spawnSync(seatbelt, ["-p", jail, options.binary, "--version"], {
        cwd,
        env,
        encoding: "utf8",
        timeout: 10_000,
        killSignal: "SIGKILL",
      });
      if (version.status !== 0) throw new Error(`Claude version probe failed: ${version.stderr}`);
      const banner = version.stdout.trim();
      const named = options.allowOtherVersion
        ? /\(Claude Code\)$/u.test(banner)
        : banner === `${options.release} (Claude Code)`;
      if (!named) throw new Error(`Unexpected Claude version banner: ${banner}`);
      return { status: version.status, stdout: version.stdout, stderr: version.stderr };
    });
    setPtyFactoryForTests((spawn) => {
      pty = nodePtyFactory({
        ...spawn,
        command: "/bin/zsh",
        args: prefixShellArgument(spawn.args, `export PATH=${shellQuote(executablePath)}`),
        env: { ...env, ELWOOD_SESSION_ID: spawn.env["ELWOOD_SESSION_ID"] ?? "" },
      });
      pty.onExit(() => {
        ptyClosed = true;
      });
      return pty;
    });
    session = await startClaude({ cwd, stateDir, model: "claude-sonnet-4-6", autoupdate: false });
    return { session, home, close };
  } catch (error) {
    await close();
    throw error;
  }
}

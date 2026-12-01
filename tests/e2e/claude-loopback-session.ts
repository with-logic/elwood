/** Native Claude with a private home and a loopback-only provider (PRD §12). */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";
import { type ClaudeSessionApi, startClaude } from "../../src/index.ts";
import { nodePtyFactory } from "../../src/pty/node.ts";
import type { PtyProcess } from "../../src/pty/types.ts";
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
import { closeClaudeLoopback } from "./claude-loopback-cleanup.ts";
import {
  loopbackSandbox,
  prepareClaudeLoopbackGateway,
  seedClaudeLoopbackHome,
} from "./claude-loopback-env.ts";
import { registerPrivateHome } from "./home-guard.ts";
import { prefixShellArgument } from "./prefix-shell-argument.ts";
import {
  markScratchOwner,
  ownedScratchPrefixes,
  scratchPrefixesFor,
  sweepAbandonedScratch,
} from "./scratch-ownership/index.ts";
import { secureScratchRoot } from "./scratch-ownership/private-root.ts";
import { waitFor } from "./wait-for.ts";

type Options = {
  readonly binary: string;
  readonly release: string;
  readonly allowOtherVersion?: boolean;
  readonly allowBashFixture?: boolean;
};

// A short path keeps Claude's socket inside the fixture. Overlong paths fall back to shared /tmp.
const loopbackTempRoot = "/tmp";

/** The caller owns one native fixture at a time. Close it before starting another. */
export async function openClaudeLoopback(gateway: Server, options: Options) {
  if (process.platform !== "darwin" || !existsSync(loopbackSandbox))
    throw new Error("macOS sandbox-exec is required for loopback isolation");
  if (!existsSync(options.binary)) throw new Error(`Claude ${options.release} is required`);
  sweepAbandonedScratch(scratchPrefixesFor("loopback"), loopbackTempRoot);
  const root = realpathSync(
    mkdtempSync(join(secureScratchRoot(loopbackTempRoot), ownedScratchPrefixes.claudeLoopback)),
  );
  const home = join(root, "home");
  const cwd = join(root, "project");
  const stateDir = join(root, "state");
  const bin = join(root, "bin");
  let releaseHome: (() => void) | undefined;
  let session: ClaudeSessionApi | undefined;
  let pty: PtyProcess | undefined;
  let ptyClosed = false;
  const close = () =>
    closeClaudeLoopback(
      root,
      () => session?.teardown().catch(() => session?.kill()),
      async () => {
        if (pty !== undefined && !ptyClosed) {
          pty.kill("SIGKILL");
          await waitFor(() => ptyClosed || undefined, "the isolated Claude process to exit", 5_000);
        }
      },
      [
        async () => {
          gateway.closeAllConnections();
          await new Promise<void>((resolve) => gateway.close(() => resolve()));
        },
        resetRuntimeSeamsForTests,
        resetSocketHomeRootForTests,
        () => releaseHome?.(),
      ],
    );
  try {
    markScratchOwner(root);
    for (const dir of [home, cwd, stateDir, bin]) mkdirSync(dir, { mode: 0o700 });
    releaseHome = registerPrivateHome(home);
    seedClaudeLoopbackHome(home, cwd, options.release, options.allowBashFixture);
    const { jail, env, executablePath } = await prepareClaudeLoopbackGateway(gateway, {
      root,
      home,
      bin,
      binary: options.binary,
    });
    setSocketHomeRootForTests(root);
    setCommandRunnerForTests(() => {
      const version = spawnSync(loopbackSandbox, ["-p", jail, options.binary, "--version"], {
        cwd,
        env,
        encoding: "utf8",
        timeout: 10_000,
        killSignal: "SIGKILL",
      });
      if (version.status !== 0) throw new Error(`Claude version probe failed: ${version.stderr}`);
      const banner = version.stdout.trim();
      const isAllowedClaudeVersionBanner = options.allowOtherVersion
        ? /\(Claude Code\)$/u.test(banner)
        : banner === `${options.release} (Claude Code)`;
      if (!isAllowedClaudeVersionBanner)
        throw new Error(`Unexpected Claude version banner: ${banner}`);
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
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Claude loopback startup and cleanup failed",
        {
          cause: error,
        },
      );
    }
    throw error;
  }
}

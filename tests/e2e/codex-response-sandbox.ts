/** Private pinned CLI and physical-input bounds for real response isolation (C-API-48). */
import { chmodSync, copyFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { CodexSessionOptions } from "../../src/index.ts";
import { nodePtyFactory } from "../../src/pty/node.ts";
import { runProbe } from "../../src/runtime/probe/index.ts";
import { setCommandRunnerForTests, setPtyFactoryForTests } from "../../src/runtime/seams.ts";
import { shellQuote } from "../../src/runtime/shell.ts";
import { privateTempDir } from "../helpers/private-temp.ts";
import { copyCodexAuth, userCodexAuthPath } from "./codex-home.ts";
import { registerPrivateHome } from "./home-guard.ts";
import { prefixShellArgument } from "./prefix-shell-argument.ts";
import { pinResponseLaunchCommand } from "./response/launch.ts";
import { markScratchOwner, ownedScratchPrefixes } from "./scratch-ownership/index.ts";
import { secureScratchRoot } from "./scratch-ownership/private-root.ts";
import { stopProcessesUnder } from "./scratch-processes.ts";
import { isTerminalProtocolReply } from "./terminal-protocol-reply.ts";

export const responseModel = "gpt-6-luna";
export const responseBinary = join(
  homedir(),
  ".codex/packages/standalone/releases/0.159.2-aarch64-apple-darwin/bin/codex",
);

export async function nativeResponseSandbox() {
  const scratchRoot = secureScratchRoot();
  const root = realpathSync(
    privateTempDir({
      prefix: ownedScratchPrefixes.codexResponse,
      userHome: dirname(userCodexAuthPath),
      root: scratchRoot,
    }),
  );
  const home = join(root, "home");
  const cwd = join(root, "project");
  const stateDir = join(root, "state");
  const bin = join(root, "bin");
  const binary = join(bin, "codex");
  // Codex 0.159.2 may start an app-server daemon for `home`, which outlives the TUI.
  let unregisterHome = () => {};
  const dispose = () => {
    unregisterHome();
    stopProcessesUnder(root, { scratchRoot });
    rmSync(root, { recursive: true, force: true });
  };
  try {
    markScratchOwner(root);
    for (const dir of [home, cwd, stateDir, bin]) mkdirSync(dir, { mode: 0o700 });
    unregisterHome = registerPrivateHome(home);
    copyFileSync(responseBinary, binary);
    chmodSync(binary, 0o700);
    copyCodexAuth(home);
    writeFileSync(
      join(home, "config.toml"),
      `check_for_update_on_startup = false\n[projects.${JSON.stringify(cwd)}]\ntrust_level = "trusted"\n[tui]\nstatus_line = ["model-with-reasoning"]\n`,
      { mode: 0o600 },
    );
    const version = await runProbe("env", [`CODEX_HOME=${home}`, binary, "--version"]);
    if (version.status !== 0 || version.stdout.trim() !== "codex-cli 0.159.2")
      throw new Error("Pinned Codex version unavailable");
    if ((await runProbe("env", [`CODEX_HOME=${home}`, binary, "login", "status"])).status !== 0)
      throw new Error("Private Codex authentication unavailable");
    const pin = (args: readonly string[]) =>
      prefixShellArgument(
        args,
        `export CODEX_HOME=${shellQuote(home)} PATH=${shellQuote(bin)}:"$PATH"`,
      );
    setCommandRunnerForTests((command, args) =>
      runProbe("env", [`ZDOTDIR=${home}`, command, ...pin(args)]),
    );
    let prompt: string | undefined;
    let resumed = false;
    const writes = { enters: 0, pastes: 0 };
    setPtyFactoryForTests((options) => {
      const pinned = pinResponseLaunchCommand(options.args.at(-1), {
        resumed,
        model: responseModel,
      });
      const pty = nodePtyFactory({
        ...options,
        args: pin([...options.args.slice(0, -1), pinned]),
        env: { ...options.env, CODEX_HOME: home, ZDOTDIR: home },
      });
      return {
        ...pty,
        write(data) {
          const input = typeof data === "string" ? data : Buffer.from(data).toString();
          if (!isTerminalProtocolReply(input)) {
            if (prompt === undefined)
              throw new Error("Unexpected startup/application input intercepted");
            if (input === "\r") {
              if (++writes.enters !== 1) throw new Error("Extra Enter intercepted");
            } else {
              if (++writes.pastes !== 1) throw new Error("Extra application input intercepted");
              if (input !== `\x1b[200~${prompt}\x1b[201~`)
                throw new Error("Unexpected paste intercepted");
            }
          }
          pty.write(data);
        },
      };
    });
    return {
      root,
      home,
      cwd,
      stateDir,
      writes,
      dispose,
      begin(nextPrompt: string) {
        prompt = nextPrompt;
        writes.enters = 0;
        writes.pastes = 0;
      },
      end() {
        prompt = undefined;
      },
      resume() {
        resumed = true;
      },
    };
  } catch (error) {
    try {
      dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Native response sandbox setup failed");
    }
    throw error;
  }
}

/** Shared pinned, no-tools session policy for both native response proofs. */
export function noToolsResponseOptions(
  sandbox: Pick<Awaited<ReturnType<typeof nativeResponseSandbox>>, "cwd" | "stateDir">,
  onToolAttempt: () => void,
): CodexSessionOptions {
  return {
    cwd: sandbox.cwd,
    stateDir: sandbox.stateDir,
    model: responseModel,
    reasoningEffort: "low",
    autotrust: true,
    autoupdate: false,
    sandbox: "read-only",
    approvalPolicy: "never",
    initialSize: { cols: 140, rows: 35 },
    hooks: {
      PreToolUse: () => {
        onToolAttempt();
        return {
          permissionDecision: "deny",
          permissionDecisionReason: "This response fixture permits no tools.",
        };
      },
    },
  };
}

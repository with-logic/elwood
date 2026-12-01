/** Private current-Codex PTY and parent-state checks for native questions (PRD §12). */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { nodePtyFactory } from "../../../src/pty/node.ts";
import type { PtyExit } from "../../../src/pty/types.ts";
import { runProbe } from "../../../src/runtime/probe/index.ts";
import { attachPtyTerminal } from "../../../src/terminal/headless.ts";
import { privateTempDir } from "../../helpers/private-temp.ts";
import { parentCodexConfigurationFingerprint } from "../codex-parent-state.ts";
import { registerPrivateHome } from "../home-guard.ts";
import { assertParentEnvironmentUnchanged } from "../parent-environment.ts";
import { markScratchOwner, ownedScratchPrefixes } from "../scratch-ownership/index.ts";
import { secureScratchRoot } from "../scratch-ownership/private-root.ts";

export const questionCodexBinary = join(homedir(), ".local/bin/codex");
export const questionCodexVersion = "codex-cli 0.172.0";
export const questionCodexModel = "gpt-6-luna";

/** The status footer row the sandbox's `status_line` draws, lowercased, such as `gpt-6-luna low`. */
export function codexFooterRow(screen: string): string | undefined {
  const prefix = `  ${questionCodexModel} `;
  return screen
    .split("\n")
    .find((line) => line.toLowerCase().startsWith(prefix))
    ?.trim()
    .toLowerCase();
}

/** Capture coordinates and the PTY viewport must describe the same native layout. */
export const nativeQuestionSize = { cols: 140, rows: 45 } as const;

/** Why a native Codex question proof is skipped, or false when it can run. */
export function codexQuestionProofSkip(turns: string): string | false {
  if (process.env["ELWOOD_NATIVE_QUESTIONS_PROOF"] !== "1")
    return `set ELWOOD_NATIVE_QUESTIONS_PROOF=1 for ${turns}`;
  return pinnedCodexSkip();
}

/**
 * Why the pinned Codex cannot run, or false when it can: its binary, code-mode host and version,
 * and the auth its sandbox copies. The installed binary can update past the pin.
 */
export function pinnedCodexSkip(): string | false {
  if (!(existsSync(questionCodexBinary) && existsSync(join(homedir(), ".codex/auth.json"))))
    return "requires pinned Codex and auth";
  const installed = realpathSync(questionCodexBinary);
  if (!existsSync(join(dirname(installed), "codex-code-mode-host")))
    return "requires the pinned Codex code-mode host";
  // `--version` gets a throwaway CODEX_HOME, as the sandbox's own version check does.
  const home = mkdtempSync(join(secureScratchRoot(), ownedScratchPrefixes.codexVersion));
  try {
    markScratchOwner(home);
    const found = spawnSync(installed, ["--version"], {
      encoding: "utf8",
      timeout: 10_000,
      env: { ...process.env, CODEX_HOME: home },
    }).stdout?.trim();
    return found === questionCodexVersion
      ? false
      : `requires ${questionCodexVersion}, found ${found || "no version"}`;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
/** Let Codex flush its private home before escalating a stopped capture to SIGKILL. */
const shutdownGraceMs = 2_000;

export async function nativeCodexQuestionFiles() {
  const environment = { ...process.env };
  const configurationFingerprint = parentCodexConfigurationFingerprint();
  const parentHome = join(homedir(), ".codex");
  const root = realpathSync(
    privateTempDir({
      prefix: ownedScratchPrefixes.codexQuestions,
      userHome: parentHome,
      root: secureScratchRoot(),
    }),
  );
  const home = join(root, "home");
  const cwd = join(root, "project");
  const binary = join(root, "bin", "codex");
  let unregisterHome = () => {};
  try {
    markScratchOwner(root);
    for (const dir of [home, cwd, join(root, "bin")]) mkdirSync(dir, { mode: 0o700 });
    unregisterHome = registerPrivateHome(home);
    const installed = realpathSync(questionCodexBinary);
    copyFileSync(installed, binary);
    chmodSync(binary, 0o700);
    const host = join(root, "bin", "codex-code-mode-host");
    copyFileSync(join(dirname(installed), "codex-code-mode-host"), host);
    chmodSync(host, 0o700);
    copyFileSync(join(parentHome, "auth.json"), join(home, "auth.json"));
    chmodSync(join(home, "auth.json"), 0o600);
    writeFileSync(
      join(home, "config.toml"),
      `check_for_update_on_startup = false\n[projects.${JSON.stringify(cwd)}]\ntrust_level = "trusted"\n[tui]\nstatus_line = ["model-with-reasoning"]\n`,
      { mode: 0o600 },
    );
    const version = await runProbe("env", [
      `CODEX_HOME=${home}`,
      `ZDOTDIR=${home}`,
      binary,
      "--version",
    ]);
    if (version.status !== 0 || version.error || version.stdout.trim() !== questionCodexVersion)
      throw new Error(
        `Pinned Codex question version unavailable: expected ${questionCodexVersion}, found ${version.stdout.trim() || "no version"}`,
      );
    return {
      root,
      home,
      cwd,
      binary,
      dispose() {
        unregisterHome();
        rmSync(root, { recursive: true, force: true });
        if (existsSync(root)) throw new Error("Private Codex question sandbox remains");
        assertParentEnvironmentUnchanged(environment, process.env);
        if (configurationFingerprint !== parentCodexConfigurationFingerprint())
          throw new Error("Parent Codex configuration changed");
      },
    };
  } catch (error) {
    unregisterHome();
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

export async function nativeCodexQuestionSandbox() {
  const files = await nativeCodexQuestionFiles();
  const { binary, cwd, home } = files;
  try {
    const pty = nodePtyFactory({
      command: binary,
      args: [
        "--model",
        questionCodexModel,
        "-c",
        'model_reasoning_effort="low"',
        "--sandbox",
        "read-only",
        "--ask-for-approval",
        "never",
        "--no-alt-screen",
      ],
      cwd,
      env: { ...process.env, CODEX_HOME: home, ZDOTDIR: home },
      size: nativeQuestionSize,
    });
    let exitResult: PtyExit | undefined;
    const exit = new Promise<void>((resolve) => {
      pty.onExit((result) => {
        exitResult = result;
        resolve();
      });
    });
    const terminal = attachPtyTerminal(nativeQuestionSize, pty, () => {});
    return {
      ...files,
      pty,
      terminal,
      get exitResult() {
        return exitResult;
      },
      async dispose() {
        try {
          if (!exitResult) {
            pty.kill("SIGTERM");
            const deadline = setTimeout(() => pty.kill("SIGKILL"), shutdownGraceMs);
            await exit.finally(() => clearTimeout(deadline));
          }
        } finally {
          terminal.dispose();
          files.dispose();
        }
      },
    };
  } catch (error) {
    files.dispose();
    throw error;
  }
}

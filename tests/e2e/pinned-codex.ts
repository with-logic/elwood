/**
 * Runs one installed standalone Codex release, for proofs that need that exact version
 * whatever Codex the user's `PATH` resolves to (PRD §12, C-E2E-41). The release stays the
 * user's own install under `packages/standalone/releases` in their Codex home, which is only
 * read; a private directory holds the only `codex` link to it, and both Elwood's probes and
 * the session's login shell put that directory first on `PATH`, after the user's profile has
 * run. `CODEX_HOME` stays the test's private home, so the release never updates itself or
 * the user's `current` link.
 */

import { existsSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { nodePtyFactory } from "../../src/pty/node.ts";
import { runProbe } from "../../src/runtime/probe/index.ts";
import {
  resetRuntimeSeamsForTests,
  setCommandRunnerForTests,
  setPtyFactoryForTests,
} from "../../src/runtime/seams.ts";
import { shellQuote } from "../../src/runtime/shell.ts";
import { privateTempDir, removeOrReport } from "../helpers/private-temp.ts";
import { userCodexAuthPath } from "./codex-home.ts";
import { prefixShellArgument } from "./prefix-shell-argument.ts";
import { markScratchOwner, ownedScratchPrefixes } from "./scratch-ownership/index.ts";
import { secureScratchRoot } from "./scratch-ownership/private-root.ts";

const userCodexHome = dirname(userCodexAuthPath);
const releaseArch = process.arch === "arm64" ? "aarch64" : "x86_64";

/** The binary of the installed standalone Codex `version`, if this Mac has that release. */
export function installedCodexRelease(version: string): string | undefined {
  const release = `${version}-${releaseArch}-apple-darwin`;
  const binary = join(userCodexHome, "packages/standalone/releases", release, "bin/codex");
  return existsSync(binary) ? binary : undefined;
}

/**
 * Points Elwood's probes and PTY launches at the Codex `binary` until the returned restore
 * runs, which resets the seams and removes the private directory.
 */
export function pinInstalledCodex(binary: string): () => void {
  const bin = privateTempDir({
    prefix: ownedScratchPrefixes.codexPinned,
    userHome: userCodexHome,
    label: "Codex home",
    root: secureScratchRoot(),
  });
  try {
    markScratchOwner(bin);
    symlinkSync(binary, join(bin, "codex"));
  } catch (error) {
    removeOrReport(bin, "pinned Codex directory");
    throw error;
  }
  const pin = (args: readonly string[]) =>
    prefixShellArgument(args, `export PATH=${shellQuote(bin)}:"$PATH"`);
  setCommandRunnerForTests((command, args, options) => runProbe(command, pin(args), options));
  setPtyFactoryForTests((options) => nodePtyFactory({ ...options, args: pin(options.args) }));
  return () => {
    resetRuntimeSeamsForTests();
    removeOrReport(bin, "pinned Codex directory");
  };
}

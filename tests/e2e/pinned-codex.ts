/**
 * Runs one installed standalone Codex release, for proofs that need that exact version
 * whatever Codex the user's `PATH` resolves to (PRD §12, C-E2E-41). The release stays the
 * user's own install under `packages/standalone/releases` in their Codex home, which is only
 * read; a private directory holds the only `codex` link to it, and both Elwood's probes and
 * the session's login shell put that directory first on `PATH`, after the user's profile has
 * run. `CODEX_HOME` stays the test's private home, so the release never updates itself or
 * the user's `current` link.
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { userCodexAuthPath } from "./codex-home.ts";
import { pinInstalledBinary } from "./pinned-binary.ts";
import { ownedScratchPrefixes } from "./scratch-ownership/index.ts";

const userCodexHome = dirname(userCodexAuthPath);
const releaseArch = process.arch === "arm64" ? "aarch64" : "x86_64";

/** The binary of the installed standalone Codex `version`, if this Mac has that release. */
export function installedCodexBinary(version: string): string | undefined {
  const release = `${version}-${releaseArch}-apple-darwin`;
  const binary = join(userCodexHome, "packages/standalone/releases", release, "bin/codex");
  return existsSync(binary) ? binary : undefined;
}

/**
 * Points Elwood's probes and PTY launches at the Codex `binary` (from `installedCodexBinary`)
 * until the returned restore runs, which resets the seams and removes the private directory.
 */
export function pinCodexBinary(binary: string): () => void {
  return pinInstalledBinary({
    name: "Codex",
    binary,
    prefix: ownedScratchPrefixes.codexPinned,
    userHome: userCodexHome,
    label: "Codex home",
  });
}

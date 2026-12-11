/**
 * Runs an older Claude the user already has installed, for proofs that need a version before
 * the one on `PATH` (PRD §12, C-E2E-28). The version stays the user's own native install under
 * `~/.local/share/claude/versions`; a private directory holds the only `claude` link to it, and
 * both the version probe and the session's login shell put that directory first on `PATH`,
 * after the user's profile has run, so they resolve the same binary (C-PTY-08). Claude's own
 * updater is off for these launches, so an older Claude never replaces the user's install.
 */

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { compareVersions, parseVersion } from "../../../src/core/versions.ts";
import { runProbe } from "../../../src/runtime/probe/index.ts";
import { probeShellCommand, userShell } from "../../../src/runtime/shell.ts";
import { userConfigDir } from "../claude-home.ts";
import { ownedScratchPrefixes } from "../scratch-ownership/index.ts";
import { pinInstalledBinary } from "./binary.ts";

const versionsDir = join(homedir(), ".local/share/claude/versions");

/**
 * The version of the Claude on `PATH`, or null when it is unparseable. It is probed only when
 * Claude can run here (`skip` undefined), so a run that skips Claude pays no login shell.
 */
export async function installedClaudeVersion(skip: string | undefined): Promise<string | null> {
  if (skip !== undefined) return null;
  const probe = probeShellCommand("claude --version", "claude");
  return parseVersion((await runProbe(userShell(), probe)).stdout);
}

/** Whether native Claude `version` is installed, so `pinInstalledClaude` can run it. */
export function claudeInstalled(version: string): boolean {
  return existsSync(join(versionsDir, version));
}

/** The newest installed native Claude at or above `floor` and below `before`, if there is one. */
export function installedClaudeBefore(before: string, floor: string): string | undefined {
  if (!existsSync(versionsDir)) return undefined;
  return readdirSync(versionsDir)
    .filter((name) => parseVersion(name) === name)
    .filter((name) => compareVersions(name, floor) >= 0 && compareVersions(name, before) < 0)
    .sort(compareVersions)
    .at(-1);
}

/**
 * Points Elwood's version probe and PTY launches at installed Claude `version` until the
 * returned restore runs, which resets the seams and removes the private directory.
 */
export function pinInstalledClaude(version: string): () => void {
  return pinClaudeBinary(join(versionsDir, version));
}

/** Pins the exact Claude executable supplied by the daily canary (PRD §12). */
export function pinClaudeBinary(binary: string): () => void {
  return pinInstalledBinary({
    name: "Claude",
    binary,
    prefix: ownedScratchPrefixes.claudePinned,
    userHome: userConfigDir,
    label: "Claude config dir",
    env: ["DISABLE_AUTOUPDATER=1"],
  });
}

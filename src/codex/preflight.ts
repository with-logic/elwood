/**
 * Codex CLI availability and version checks.
 * Implements PRD §9.2 and §10.
 */

import { elwoodError, probeFailureDetails } from "../core/errors.ts";
import { verifyBeforeUpdate } from "../core/update-verification.ts";
import { compareVersions, parseVersion } from "../core/versions.ts";
import { buildUpdateWarning } from "../core/warnings/update.ts";
import {
  type LaunchWarning,
  launchWarnings,
  type PreflightWarning,
  versionUnparseableWarning,
} from "../core/warnings/version.ts";
import {
  createDirectoryProbeCache,
  type ProbeDirectory,
  readInDirectory,
} from "../runtime/probe/directory-key.ts";
import { type CommandOptions, currentCommandRunner, currentPlatform } from "../runtime/seams.ts";
import { probeShellCommand, userShell } from "../runtime/shell.ts";
import {
  type AutoupdateOutcome,
  cachedAutoupdate,
  maxSettledPreflightDirectoryResults,
} from "../runtime/update/once.ts";
import { supportsCodexProfileFiles } from "./config/profile.ts";
import { readCodexVersion, runCodexUpdate } from "./version-probe.ts";

export const minimumCodexVersion = "0.124.0";
export type CodexCliCapabilities = { readonly supportsHookTrustBypass: boolean };
export type CodexPreflightWarning = LaunchWarning;
// Matching-directory capability reads share a run and retain only the derived boolean.
// A rejected probe is not retained, so a transient `--help` failure does not
// poison every later Codex start in the process (C-LIFE-11) — a later start re-probes.
const capabilityProbe = createDirectoryProbeCache<CodexCliCapabilities>(
  maxSettledPreflightDirectoryResults,
);

/**
 * The compatibility gate alone, without the launch's version warning; launches call
 * `preflightCodexLaunch`.
 */
export async function preflightCodex(
  strictVersionCheck: boolean,
  autoupdate = false,
  directory?: ProbeDirectory,
): Promise<PreflightWarning | undefined> {
  return (await checkCodex(strictVersionCheck, autoupdate, directory)).warning;
}

/**
 * A launch's preflight (§9.2): capabilities from the same version result as the compatibility
 * gate, and the launch's warnings: the gate's, then `agent_version_newer_than_verified` for the
 * version that gate read (C-LIFE-15).
 */
export async function preflightCodexLaunch(
  strictVersionCheck: boolean,
  autoupdate: boolean,
  directory?: ProbeDirectory,
): Promise<{
  readonly supportsFileProfiles: boolean;
  readonly warnings: readonly CodexPreflightWarning[];
}> {
  const { supportsFileProfiles, warning, version } = await checkCodex(
    strictVersionCheck,
    autoupdate,
    directory,
  );
  return { supportsFileProfiles, warnings: launchWarnings("codex", warning, version) };
}

/** The gate's capabilities, warning and version read after any update step (`null`: unparsed). */
async function checkCodex(
  strictVersionCheck: boolean,
  autoupdate: boolean,
  directory: ProbeDirectory | undefined,
): Promise<{
  readonly supportsFileProfiles: boolean;
  readonly warning: PreflightWarning | undefined;
  readonly version: string | null;
}> {
  // Platform check is synchronous and first: unsupported hosts throw before
  // any subprocess is spawned.
  if (currentPlatform() !== "darwin") {
    throw elwoodError("unsupported_platform", "Elwood currently supports macOS only.");
  }
  const workspace = directory ?? { cwd: process.cwd() };
  let updateOutcome: AutoupdateOutcome | undefined;
  if (autoupdate) {
    // Best-effort: the shared update never rejects; on failure we re-read and fall through to the
    // compatibility gate — fatal only when the INSTALLED CLI is below the minimum (C-LIFE-11).
    // Only a test that reset the update module without setting a coordinator sees a throw here.
    updateOutcome = await cachedAutoupdate(
      "codex",
      () =>
        verifyBeforeUpdate(
          () => readCodexVersion(workspace),
          () => runCodexUpdate(workspace),
        ),
      () => capabilityProbe.clear(),
    );
  }
  const result = await readCodexVersion(workspace);
  const version = parseVersion(result.stdout);
  if (!version) {
    if (strictVersionCheck) {
      throw elwoodError("codex_version_unsupported", "Could not parse Codex CLI version.");
    }
    const warning = versionUnparseableWarning("codex", result.stdout);
    return { supportsFileProfiles: false, warning, version: null };
  }
  if (compareVersions(version, minimumCodexVersion) < 0) {
    throw elwoodError(
      "codex_version_unsupported",
      `Codex CLI ${minimumCodexVersion} or newer is required for Elwood hooks.`,
      { version, minimumCodexVersion },
    );
  }
  // Installed CLI is compatible: a failed best-effort update is a warning, not a start failure.
  return {
    supportsFileProfiles: supportsCodexProfileFiles(version),
    warning:
      updateOutcome?.ok === false
        ? buildUpdateWarning("codex", version, updateOutcome.error)
        : undefined,
    version,
  };
}

export function detectCodexCliCapabilities(
  directory: ProbeDirectory = { cwd: process.cwd() },
): Promise<CodexCliCapabilities> {
  // Matching-directory first spawns share a probe; a rejected read is not retained.
  // A later start retries instead of inheriting the failure.
  return readInDirectory(
    capabilityProbe,
    directory.cwd,
    detectCapabilities,
    directory.identity,
    directory.env,
  );
}

async function detectCapabilities(options: CommandOptions): Promise<CodexCliCapabilities> {
  const result = await currentCommandRunner()(
    userShell(),
    probeShellCommand("codex --help"),
    options,
  );
  // A bounded probe (timeout/overflow) or nonzero exit is a diagnosable
  // startup failure, not "capability unsupported" — surface it with cause.
  if (result.error !== undefined || result.status !== 0) {
    throw elwoodError("codex_start_failed", "`codex --help` failed.", probeFailureDetails(result));
  }
  const help = `${result.stdout}\n${result.stderr}`;
  return { supportsHookTrustBypass: help.includes("--dangerously-bypass-hook-trust") };
}

export function resetCodexPreflightCacheForTests(): void {
  capabilityProbe.clear();
}

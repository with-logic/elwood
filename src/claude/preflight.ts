/**
 * Claude availability and version checks.
 * Implements PRD §9.2 and §10.
 */

import { elwoodError, notFoundDetails, probeFailureDetails } from "../core/errors.ts";
import type { ElwoodWarningEvent } from "../core/types.ts";
import { verifyBeforeUpdate } from "../core/update-verification.ts";
import { compareVersions, parseVersion } from "../core/versions.ts";
import { buildUpdateWarning, type DistributiveOmit } from "../core/warnings/update.ts";
import { launchWarnings, unparseableVersionWarning } from "../core/warnings/version.ts";
import { type ProbeDirectory, probeCommandOptions } from "../runtime/probe/directory-key.ts";
import { isProbeSetupError } from "../runtime/probe/setup-error.ts";
import { type CommandResult, currentCommandRunner, currentPlatform } from "../runtime/seams.ts";
import { probeShellCommand, userShell } from "../runtime/shell.ts";
import {
  type AutoupdateOutcome,
  cachedAutoupdate,
  cachedVersionRead,
} from "../runtime/update/once.ts";

export const minimumClaudeVersion = "2.1.144";
/** The first Claude whose workspace prompt discloses the folder's hooks (§5.3, §5.4). */
export const claudeHooksDisclosureVersion = "2.1.329";

/**
 * Whether the installed Claude can disclose hooks on its workspace prompt, from the same cached
 * `--version` read the preflight made. This is the version's capability, not whether a given
 * prompt disclosed hooks. An unparseable version cannot vouch for it.
 */
export async function claudeCanDiscloseHooks(directory: ProbeDirectory): Promise<boolean> {
  const version = parseVersion((await readClaudeVersion(directory)).stdout);
  return version !== null && compareVersions(version, claudeHooksDisclosureVersion) >= 0;
}

export type ClaudePreflightWarning = DistributiveOmit<
  Extract<
    ElwoodWarningEvent,
    { readonly code: "version_unparseable" | "agent_update_failed" | "agent_version_unverified" }
  >,
  "elwoodSessionId"
>;

/**
 * A launch's preflight (§9.2): `preflightClaude`'s checks, then its warning and, from the same
 * cached `--version` read, `agent_version_unverified` when that Claude is newer than the newest
 * verified one (C-LIFE-15).
 */
export async function preflightClaudeLaunch(
  strictVersionCheck: boolean,
  autoupdate: boolean,
  directory: ProbeDirectory,
): Promise<readonly ClaudePreflightWarning[]> {
  const warning = await preflightClaude(strictVersionCheck, autoupdate, directory);
  const version = parseVersion((await readClaudeVersion(directory)).stdout);
  return launchWarnings("claude", warning, version);
}

export async function preflightClaude(
  strictVersionCheck: boolean,
  autoupdate = false,
  directory?: ProbeDirectory,
): Promise<ClaudePreflightWarning | undefined> {
  // Platform check is synchronous and first: unsupported hosts throw before
  // any subprocess is spawned.
  if (currentPlatform() !== "darwin") {
    throw elwoodError("unsupported_platform", "Elwood currently supports macOS only.");
  }
  const workspace = directory ?? { cwd: process.cwd() };
  let updateOutcome: AutoupdateOutcome | undefined;
  if (autoupdate) {
    // Best-effort: current callers share one outcome; a local non-attempt allows a later retry.
    // On failure we re-read the installed version and apply the compatibility gate — a failed
    // update is only fatal when the INSTALLED CLI is below the minimum (C-LIFE-11). Only a test
    // that reset the update module without setting a coordinator sees a throw here instead.
    updateOutcome = await cachedAutoupdate("claude", () =>
      verifyBeforeUpdate(
        () => readClaudeVersion(workspace),
        () => runClaudeUpdate(workspace),
      ),
    );
  }
  const result = await readClaudeVersion(workspace);
  const version = parseVersion(result.stdout);
  if (!version) {
    if (strictVersionCheck) {
      throw elwoodError("claude_version_unsupported", "Could not parse Claude Code version.");
    }
    return unparseableVersionWarning("claude", result.stdout);
  }
  if (compareVersions(version, minimumClaudeVersion) < 0) {
    throw elwoodError(
      "claude_version_unsupported",
      `Claude Code ${minimumClaudeVersion}+ is required.`,
      {
        found: version,
        required: minimumClaudeVersion,
      },
    );
  }
  // Installed CLI is compatible: a failed best-effort update is a warning (naming the installed
  // version that will be used), not a start failure.
  return updateOutcome?.ok === false
    ? buildUpdateWarning("claude", version, updateOutcome.error)
    : undefined;
}

async function runClaudeUpdate(directory: ProbeDirectory): Promise<void> {
  const options = probeCommandOptions(directory);
  const result = await currentCommandRunner()(
    userShell(),
    probeShellCommand("claude update"),
    options,
  );
  if (result.status !== 0) {
    throw elwoodError(
      "claude_update_failed",
      "`claude update` failed.",
      probeFailureDetails(result),
    );
  }
}

async function readClaudeVersion(directory: ProbeDirectory): Promise<CommandResult> {
  // The mapping to typed errors runs on every call (cache hit or miss) so all
  // callers throw identically; only the subprocess is deduped.
  const result = await cachedVersionRead(
    "claude",
    (options) =>
      Promise.resolve(
        currentCommandRunner()(
          userShell(),
          probeShellCommand("claude --version", "claude"),
          options,
        ),
      ),
    directory,
  );
  const missingCommand = result.error?.code === "ENOENT" || result.commandLookupFailed === true;
  if (missingCommand && !isProbeSetupError(result.error)) {
    throw elwoodError(
      "claude_not_found",
      "`claude` was not found on PATH.",
      notFoundDetails(result, "claude"),
    );
  }
  if (result.status !== 0) {
    throw elwoodError(
      "claude_start_failed",
      "`claude --version` failed.",
      probeFailureDetails(result),
    );
  }
  return result;
}

// `ClaudePreflightWarning` is a DISTRIBUTED union (see DistributiveOmit), so re-attaching
// `elwoodSessionId` reconstructs each `ElwoodWarningEvent` member arm-by-arm.
type WithSessionId<W> = W extends unknown ? W & { readonly elwoodSessionId: string } : never;

/** The launch's preflight warnings as this session's warning events. */
export function preflightEvents(
  elwoodSessionId: string,
  warnings: readonly ClaudePreflightWarning[],
): WithSessionId<ClaudePreflightWarning>[] {
  return warnings.map((warning) => ({ elwoodSessionId, ...warning }));
}

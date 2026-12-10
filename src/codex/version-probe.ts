/**
 * The Codex CLI's `--version` read and `codex update` run for a launch's preflight, each through
 * the user's login shell, with their typed failures (PRD §9.2, §10).
 */

import { elwoodError, notFoundDetails, probeFailureDetails } from "../core/errors.ts";
import { type ProbeDirectory, probeCommandOptions } from "../runtime/probe/directory-key.ts";
import { isProbeSetupError } from "../runtime/probe/setup-error.ts";
import { type CommandResult, currentCommandRunner } from "../runtime/seams.ts";
import { probeShellCommand, userShell } from "../runtime/shell.ts";
import { cachedVersionRead } from "../runtime/update/once.ts";

export async function runCodexUpdate(directory: ProbeDirectory): Promise<void> {
  const options = probeCommandOptions(directory);
  const result = await currentCommandRunner()(
    userShell(),
    probeShellCommand("codex update"),
    options,
  );
  if (result.status !== 0) {
    throw elwoodError("codex_update_failed", "`codex update` failed.", probeFailureDetails(result));
  }
}

export async function readCodexVersion(directory: ProbeDirectory): Promise<CommandResult> {
  // The mapping to typed errors runs on every call (cache hit or miss) so all
  // callers throw identically; only the subprocess is deduped.
  const result = await cachedVersionRead(
    "codex",
    (options) =>
      Promise.resolve(
        currentCommandRunner()(userShell(), probeShellCommand("codex --version", "codex"), options),
      ),
    directory,
  );
  const missingCommand = result.error?.code === "ENOENT" || result.commandLookupFailed === true;
  if (missingCommand && !isProbeSetupError(result.error)) {
    throw elwoodError(
      "codex_not_found",
      "Could not find `codex` on PATH.",
      notFoundDetails(result, "codex"),
    );
  }
  if (result.status !== 0) {
    throw elwoodError(
      "codex_start_failed",
      "`codex --version` failed.",
      probeFailureDetails(result),
    );
  }
  return result;
}

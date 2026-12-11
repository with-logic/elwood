/**
 * Private temp directories for the test suites' stand-in homes (PRD §12, C-E2E-22,
 * C-E2E-23). A temp root at or inside the user's Codex home or Claude config dir would put
 * a test's state there, so creation fails closed instead. Removal takes only a directory
 * this module created.
 */

import { mkdtempSync, realpathSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathWithin } from "./path-containment.ts";

/** Vitest homes use a prefix distinct from the runtime's `elwood-` socket homes. */
export const testHomePrefix = "elwood_test_home-";

/**
 * Creates `<root>/<prefix>XXXXXX`, refusing a root at or inside the user's directory
 * that `label` names. The root defaults to `tmpdir()`.
 */
export function privateTempDir({
  prefix,
  userHome,
  label = "Codex home",
  root = tmpdir(),
}: {
  readonly prefix: string;
  readonly userHome: string;
  readonly label?: string;
  readonly root?: string;
}): string {
  if (pathWithin(realOrResolved(userHome), realOrResolved(root)))
    throw new Error(`TMPDIR is inside the user's ${label}; point it elsewhere`);
  const dir = mkdtempSync(join(root, prefix));
  created.add(dir);
  return dir;
}

/** The directories `privateTempDir` created: the only ones `removeOrReport` removes. */
const created = new Set<string>();

/** Register exit removal of a private directory. Call the returned function to keep it at exit. */
export function removeAtExit(dir: string, label: string): () => void {
  const remove = () => removeOrReport(dir, label);
  process.on("exit", remove);
  return () => process.off("exit", remove);
}

/**
 * Removes `dir`, which `label` names, if `privateTempDir` created it. Any other path, empty
 * included, is left alone. A path left alone, or a removal that fails, fails the run and is
 * reported through `report`, stderr by default, instead of thrown: a throwing `exit`
 * listener skips every listener after it, and those remove the run's other directories.
 */
export function removeOrReport(
  dir: string,
  label: string,
  report: (line: string) => void = (line) => writeSync(2, line),
): void {
  try {
    if (!created.has(dir)) throw new Error("privateTempDir did not create it");
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    process.exitCode = 1;
    const reason = error instanceof Error ? error.message : String(error);
    try {
      report(`Could not clean up the e2e ${label} ${JSON.stringify(dir)}: ${reason}\n`);
    } catch {
      // stderr is closed: the exit code still fails the run.
    }
  }
}

/** Symlinks resolved, so `/var` and `/private/var` compare equal; a missing path as given. */
function realOrResolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

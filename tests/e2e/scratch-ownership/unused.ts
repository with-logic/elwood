/** Inspect a private fixture home before reclaiming it (PRD §12, C-E2E-03/23). */
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { processRows } from "../../helpers/process-liveness.ts";

const quietMs = 6 * 60 * 60 * 1_000;
const scanTimeoutMs = 5_000;
const lsof = process.platform === "darwin" ? "/usr/sbin/lsof" : "/usr/bin/lsof";

/** Check directory entries without following symlinks outside the owned home. */
function quietSince(path: string, cutoff: number): boolean {
  const stat = lstatSync(path);
  if (Math.max(stat.mtimeMs, stat.ctimeMs) >= cutoff) return false;
  return (
    !stat.isDirectory() || readdirSync(path).every((name) => quietSince(join(path, name), cutoff))
  );
}

/** Accept only complete scans with neither command-line mentions nor open files. */
export function scratchIsUnused(dir: string, resolvedPath: string): boolean {
  const cutoff = Date.now() - quietMs;
  if (!quietSince(dir, cutoff)) return false;
  const referenced = processRows(scanTimeoutMs).some(
    ({ stat, command }) =>
      !stat.startsWith("Z") && (command.includes(dir) || command.includes(resolvedPath)),
  );
  if (referenced) return false;
  const result = spawnSync(lsof, ["-nP", "+D", resolvedPath], {
    encoding: "utf8",
    env: { LC_ALL: "C" },
    timeout: scanTimeoutMs,
  });
  return (
    result.status === 1 && result.stdout === "" && result.stderr === "" && quietSince(dir, cutoff)
  );
}

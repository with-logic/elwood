/** Inspect private fixture scratch before reclaiming it (PRD §12, C-E2E-40). */
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ScratchScanFailure } from "./scan-failure.ts";

export const scratchQuietMs = 6 * 60 * 60 * 1_000;
// Bound native probes individually and stop starting scans as the sweep budget runs out.
const scanTimeoutMs = 5_000;
export const sweepBudgetMs = 10_000;
const lsof = process.platform === "darwin" ? "/usr/sbin/lsof" : "/usr/bin/lsof";

/** Bound the next native probe by the time left in this sweep. */
export function remainingScanMs(deadlineMs: number): number {
  const remaining = Math.floor(deadlineMs - performance.now());
  if (remaining <= 0) throw new ScratchScanFailure("The scratch scan reached its time budget");
  return Math.min(remaining, scanTimeoutMs);
}

/** Check directory entries without following symlinks outside the owned scratch directory. */
export function quietSince(path: string, cutoffTimeMs: number): boolean {
  const stat = lstatSync(path);
  if (Math.max(stat.mtimeMs, stat.ctimeMs) >= cutoffTimeMs) return false;
  return (
    !stat.isDirectory() ||
    readdirSync(path).every((name) => quietSince(join(path, name), cutoffTimeMs))
  );
}

/** Return true only on a complete native scan with no open directory or file handles. */
export function noOpenFiles(realScratchPath: string, timeoutMs: number): boolean {
  const result = spawnSync(lsof, ["-nP", "+D", realScratchPath, "-Fp"], {
    encoding: "utf8",
    env: { LC_ALL: "C" },
    timeout: timeoutMs,
  });
  if (result.error || result.stderr !== "")
    throw new ScratchScanFailure("Could not complete the open-file scan");
  // Darwin can report matches with status 1. A PID record is affirmative evidence.
  if ([0, 1].includes(result.status ?? -1) && /^p\d+$/m.test(result.stdout)) return false;
  if (result.status !== 1 || result.stdout !== "")
    throw new ScratchScanFailure("Unexpected open-file result");
  return true;
}

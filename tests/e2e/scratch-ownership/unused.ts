/** Inspect a private fixture home before reclaiming it (PRD §12, C-E2E-40). */
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ScratchScanFailure } from "./scan-failure.ts";

export const scratchQuietMs = 6 * 60 * 60 * 1_000;
export const scanTimeoutMs = 5_000;
const lsof = process.platform === "darwin" ? "/usr/sbin/lsof" : "/usr/bin/lsof";

/** Check directory entries without following symlinks outside the owned home. */
export function quietSince(path: string, cutoffTimeMs: number): boolean {
  const stat = lstatSync(path);
  if (Math.max(stat.mtimeMs, stat.ctimeMs) >= cutoffTimeMs) return false;
  return (
    !stat.isDirectory() ||
    readdirSync(path).every((name) => quietSince(join(path, name), cutoffTimeMs))
  );
}

/** Return true only on a complete native scan with no open directory or file handles. */
export function noOpenFiles(realScratchPath: string): boolean {
  const result = spawnSync(lsof, ["-nP", "+D", realScratchPath, "-Fp"], {
    encoding: "utf8",
    env: { LC_ALL: "C" },
    timeout: scanTimeoutMs,
  });
  if (result.error || result.stderr !== "")
    throw new ScratchScanFailure("Could not complete the open-file scan");
  // Darwin can report matches with status 1. A PID record is affirmative evidence.
  if ([0, 1].includes(result.status ?? -1) && /^p\d+$/m.test(result.stdout)) return false;
  if (result.status !== 1 || result.stdout !== "")
    throw new ScratchScanFailure("Unexpected open-file result");
  return true;
}

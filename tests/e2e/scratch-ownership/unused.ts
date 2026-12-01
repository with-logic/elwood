/** Inspect a private fixture home before reclaiming it (PRD §12, C-E2E-40). */
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { processReferencesScratch } from "./process-references.ts";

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

/** Require six quiet hours and complete scans with no live process references. */
export function scratchIsUnused(scratchDir: string, realScratchPath: string, uid: number): boolean {
  const cutoff = Date.now() - quietMs;
  if (!quietSince(scratchDir, cutoff)) return false;
  if (processReferencesScratch([scratchDir, realScratchPath], uid, scanTimeoutMs)) return false;
  const result = spawnSync(lsof, ["-nP", "+D", realScratchPath], {
    encoding: "utf8",
    env: { LC_ALL: "C" },
    timeout: scanTimeoutMs,
  });
  if (result.error || result.stderr !== "")
    throw new Error("Could not complete the open-file scan");
  if (result.status === 0 && result.stdout !== "") return false;
  if (result.status !== 1 || result.stdout !== "") throw new Error("Unexpected open-file result");
  return quietSince(scratchDir, cutoff);
}

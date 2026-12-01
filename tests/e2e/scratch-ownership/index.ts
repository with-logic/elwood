/** Recover private e2e scratch left by an exited worker (PRD §12, C-E2E-40). */

import { lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { errnoCode } from "../../../src/core/errors.ts";
import { writePrivateFileAtomic } from "../../../src/state/files.ts";
import { readPrivateFile } from "../../../src/state/private-read.ts";
import { pathWithin } from "../../helpers/path-containment.ts";
import { type OwnedScratchPrefix, scratchOwnerMarkerName } from "./layout.ts";
import {
  localScratchOwner,
  ownerLiveness,
  parseOwnerMarker,
  type ScratchOwnerMarker,
} from "./owner-identity.ts";
import {
  privateScratchDirectory,
  type ScratchDirectory,
  secureScratchRoot,
} from "./private-root.ts";
import { liveScratchPaths, type ScratchPaths } from "./process-references.ts";
import { protectedCliPaths } from "./protected-paths.ts";
import { ScratchScanFailure, warnOnce } from "./scan-failure.ts";
import {
  noOpenFiles,
  quietSince,
  remainingScanMs,
  scratchQuietMs,
  sweepBudgetMs,
} from "./unused.ts";

export { ownedScratchPrefixes, scratchOwnerMarkerName, scratchPrefixesFor } from "./layout.ts";

// Bound reads from stale temp directories.
const markerMaxBytes = 4_096;
const owner = localScratchOwner();

/** Mark the exact private directory, throwing before a caller can seed unverifiable scratch. */
export function markScratchOwner(dir: string): ScratchDirectory {
  if (!owner) throw new Error("Could not verify the e2e scratch owner");
  const { host, boot, pidNamespace, startTime } = owner;
  const path = join(secureScratchRoot(dirname(dir)), basename(dir));
  const directory = privateScratchDirectory(path);
  const ownership: ScratchOwnerMarker = {
    dir: path,
    pid: process.pid,
    host,
    boot,
    pidNamespace,
    startTime,
  };
  const marker = JSON.stringify(ownership);
  if (Buffer.byteLength(marker) > markerMaxBytes)
    throw new Error("The e2e scratch marker is too large");
  writePrivateFileAtomic(join(path, scratchOwnerMarkerName), marker);
  return directory;
}

function abandoned(realScratchPath: string, current: ScratchOwner, warn: Warn) {
  try {
    const entry = lstatSync(realScratchPath, { bigint: true });
    if (
      !entry.isDirectory() ||
      entry.uid !== BigInt(current.fileOwner.uid) ||
      (entry.mode & 0o077n) !== 0n
    ) {
      return undefined;
    }
    const text = readPrivateFile(
      join(realScratchPath, scratchOwnerMarkerName),
      current.fileOwner,
      (reason) => new Error(reason),
      markerMaxBytes,
    );
    if (text === undefined) return undefined;
    const marker = parseOwnerMarker(text);
    if (!marker) return undefined;
    const sameContext =
      marker.dir === realScratchPath &&
      marker.host === current.host &&
      marker.boot === current.boot &&
      marker.pidNamespace === current.pidNamespace;
    if (!sameContext) return undefined;
    const liveness = ownerLiveness(marker.pid, marker.startTime, current.startTime);
    if (liveness === "unknown") warn(new ScratchScanFailure("Could not verify the scratch owner"));
    if (liveness !== "gone") return undefined;
    return { dev: entry.dev, ino: entry.ino, text };
  } catch {
    return undefined;
  }
}

function pathsOverlap(left: string, right: string): boolean {
  return pathWithin(left, right) || pathWithin(right, left);
}

type Candidate = ScratchPaths & {
  readonly ownership: NonNullable<ReturnType<typeof abandoned>>;
};
type ScratchOwner = NonNullable<typeof owner>;

type Warn = ReturnType<typeof warnOnce>;

function protectedPathsInUse(): readonly string[] {
  const paths: string[] = [];
  for (const setting of protectedCliPaths()) {
    paths.push(resolve(setting));
    try {
      paths.push(realpathSync(setting));
    } catch (error) {
      if (errnoCode(error) !== "ENOENT") throw error;
    }
  }
  return paths;
}

function findCandidates(
  root: string,
  prefixes: readonly OwnedScratchPrefix[],
  current: ScratchOwner,
  cutoffTimeMs: number,
  deadlineMs: number,
  warn: Warn,
): readonly Candidate[] {
  const realRoot = secureScratchRoot(root);
  const protectedPaths = protectedPathsInUse();
  const candidates: Candidate[] = [];
  for (const scratchEntryName of readdirSync(realRoot)) {
    if (!prefixes.some((prefix) => scratchEntryName.startsWith(prefix))) continue;
    remainingScanMs(deadlineMs);
    const realScratchPath = join(realRoot, scratchEntryName);
    const scratchDir = join(root, scratchEntryName);
    if (
      protectedPaths.some(
        (path) => pathsOverlap(scratchDir, path) || pathsOverlap(realScratchPath, path),
      )
    )
      continue;
    const ownership = abandoned(realScratchPath, current, warn);
    if (!ownership) continue;
    try {
      if (quietSince(realScratchPath, cutoffTimeMs))
        candidates.push({ scratchDir, realScratchPath, ownership });
    } catch (error) {
      warn(error);
    }
  }
  return candidates;
}

function reclaim(
  { realScratchPath, ownership }: Candidate,
  current: ScratchOwner,
  cutoffTimeMs: number,
  timeoutMs: number,
  warn: Warn,
): void {
  if (!(noOpenFiles(realScratchPath, timeoutMs) && quietSince(realScratchPath, cutoffTimeMs)))
    return;
  // Remove only while the directory and marker still match the pre-scan snapshot.
  const after = abandoned(realScratchPath, current, warn);
  if (after?.dev === ownership.dev && after.ino === ownership.ino && after.text === ownership.text)
    rmSync(realScratchPath, { recursive: true, force: true });
}

/** Leave unverified scratch in place, including those from another host, boot or namespace. */
export function sweepAbandonedScratch(
  prefixes: readonly OwnedScratchPrefix[],
  tempRoot = tmpdir(),
): void {
  if (!owner) return;
  const cutoffTimeMs = Date.now() - scratchQuietMs;
  const warn = warnOnce();
  const deadlineMs = performance.now() + sweepBudgetMs;
  let candidates: readonly Candidate[];
  let live: ReadonlySet<string>;
  try {
    candidates = findCandidates(resolve(tempRoot), prefixes, owner, cutoffTimeMs, deadlineMs, warn);
    if (candidates.length === 0) return;
    live = liveScratchPaths(candidates, owner.fileOwner.uid, remainingScanMs(deadlineMs));
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") warn(error);
    return;
  }
  for (const candidate of candidates) {
    if (live.has(candidate.realScratchPath)) continue;
    try {
      reclaim(candidate, owner, cutoffTimeMs, remainingScanMs(deadlineMs), warn);
    } catch (error) {
      warn(error);
      if (performance.now() >= deadlineMs) break;
    }
  }
}

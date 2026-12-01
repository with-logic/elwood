/** Recover private e2e homes abandoned by a worker (PRD §12, C-E2E-40). */

import { lstatSync, readdirSync, realpathSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { errnoCode } from "../../../src/core/errors.ts";
import { writePrivateFileAtomic } from "../../../src/state/files.ts";
import { readPrivateFile } from "../../../src/state/private-read.ts";
import { pathWithin } from "../../helpers/path-containment.ts";
import { type OwnedScratchPrefix, scratchOwnerMarkerName } from "./layout.ts";
import {
  localScratchOwner,
  ownerIsGone,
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
import { ScratchScanFailure } from "./scan-failure.ts";
import { noOpenFiles, quietSince, scanTimeoutMs, scratchQuietMs } from "./unused.ts";

export { ownedScratchPrefixes, scratchOwnerMarkerName } from "./layout.ts";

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

function abandoned(realScratchPath: string, current: NonNullable<typeof owner>) {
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
    if (!(sameContext && ownerIsGone(marker.pid, marker.startTime, current.startTime)))
      return undefined;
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

function warnOnce(): (error: unknown) => void {
  let warned = false;
  return (error) => {
    if (warned) return;
    warned = true;
    try {
      const detail = error instanceof ScratchScanFailure ? ` ${error.message}.` : "";
      writeSync(2, `Could not verify or reclaim abandoned e2e scratch.${detail}\n`);
    } catch {
      // stderr may already be closed. Incomplete scans still retain their directory.
    }
  };
}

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
  warn: (error: unknown) => void,
): readonly Candidate[] {
  const realRoot = secureScratchRoot(root);
  const protectedPaths = protectedPathsInUse();
  const candidates: Candidate[] = [];
  for (const home of readdirSync(realRoot)) {
    if (!prefixes.some((prefix) => home.startsWith(prefix))) continue;
    const realScratchPath = join(realRoot, home);
    const scratchDir = join(root, home);
    if (
      protectedPaths.some(
        (path) => pathsOverlap(scratchDir, path) || pathsOverlap(realScratchPath, path),
      )
    )
      continue;
    const ownership = abandoned(realScratchPath, current);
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
): void {
  if (!(noOpenFiles(realScratchPath) && quietSince(realScratchPath, cutoffTimeMs))) return;
  // Remove only while the directory and marker still match the pre-scan snapshot.
  const after = abandoned(realScratchPath, current);
  if (after?.dev === ownership.dev && after.ino === ownership.ino && after.text === ownership.text)
    rmSync(realScratchPath, { recursive: true, force: true });
}

/** Leave unverified homes in place, including those from another host, boot or namespace. */
export function sweepAbandonedScratch(prefixes: readonly OwnedScratchPrefix[]): void {
  if (!owner) return;
  const cutoffTimeMs = Date.now() - scratchQuietMs;
  const warn = warnOnce();
  let candidates: readonly Candidate[];
  let live: ReadonlySet<string>;
  try {
    candidates = findCandidates(resolve(tmpdir()), prefixes, owner, cutoffTimeMs, warn);
    if (candidates.length === 0) return;
    live = liveScratchPaths(candidates, owner.fileOwner.uid, scanTimeoutMs);
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") warn(error);
    return;
  }
  for (const candidate of candidates) {
    if (live.has(candidate.realScratchPath)) continue;
    try {
      reclaim(candidate, owner, cutoffTimeMs);
    } catch (error) {
      warn(error);
    }
  }
}

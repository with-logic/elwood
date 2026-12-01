/** Recover private e2e homes abandoned by a worker (PRD §12, C-E2E-40). */

import { lstatSync, readdirSync, realpathSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { errnoCode } from "../../../src/core/errors.ts";
import { writePrivateFileAtomic } from "../../../src/state/files.ts";
import { readPrivateFile } from "../../../src/state/private-read.ts";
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
    if (!(sameContext && ownerIsGone(marker.pid, marker.startTime))) return undefined;
    return { dev: entry.dev, ino: entry.ino, text };
  } catch {
    return undefined;
  }
}

function insideOrSame(parent: string, path: string): boolean {
  const offset = relative(parent, path);
  return offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset);
}

function pathsOverlap(left: string, right: string): boolean {
  return insideOrSame(left, right) || insideOrSame(right, left);
}

/** Leave unverified homes in place, including those from another host, boot or namespace. */
export function sweepAbandonedScratch(prefixes: readonly OwnedScratchPrefix[]): void {
  if (!owner) return;
  const root = resolve(tmpdir());
  let warned = false;
  const warn = (error: unknown) => {
    if (warned) return;
    warned = true;
    try {
      const detail = error instanceof ScratchScanFailure ? ` ${error.message}.` : "";
      writeSync(2, `Could not verify or reclaim abandoned e2e scratch.${detail}\n`);
    } catch {
      // stderr may already be closed. Incomplete scans still retain their directory.
    }
  };
  let realRoot: string;
  let homes: string[];
  const protectedPaths: string[] = [];
  try {
    realRoot = secureScratchRoot(root);
    homes = readdirSync(realRoot);
    for (const protectedPath of protectedCliPaths()) {
      protectedPaths.push(resolve(protectedPath));
      try {
        protectedPaths.push(realpathSync(protectedPath));
      } catch (error) {
        if (errnoCode(error) !== "ENOENT") throw error;
      }
    }
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") warn(error);
    return;
  }

  const cutoff = Date.now() - scratchQuietMs;
  const candidates: Array<
    ScratchPaths & { readonly ownership: NonNullable<ReturnType<typeof abandoned>> }
  > = [];
  for (const home of homes) {
    if (!prefixes.some((prefix) => home.startsWith(prefix))) continue;
    const realScratchPath = join(realRoot, home);
    const scratchDir = join(root, home);
    if (
      protectedPaths.some(
        (path) => pathsOverlap(scratchDir, path) || pathsOverlap(realScratchPath, path),
      )
    )
      continue;
    const ownership = abandoned(realScratchPath, owner);
    if (!ownership) continue;
    try {
      if (quietSince(realScratchPath, cutoff))
        candidates.push({ scratchDir, realScratchPath, ownership });
    } catch (error) {
      warn(error);
    }
  }
  if (candidates.length === 0) return;
  let live: ReadonlySet<string>;
  try {
    live = liveScratchPaths(candidates, owner.fileOwner.uid, scanTimeoutMs);
  } catch (error) {
    warn(error);
    return;
  }
  for (const { realScratchPath, ownership } of candidates) {
    if (live.has(realScratchPath)) continue;
    try {
      if (!(noOpenFiles(realScratchPath) && quietSince(realScratchPath, cutoff))) continue;
      // Remove only while the directory and marker still match the pre-scan snapshot.
      const after = abandoned(realScratchPath, owner);
      if (
        after?.dev === ownership.dev &&
        after.ino === ownership.ino &&
        after.text === ownership.text
      )
        rmSync(realScratchPath, { recursive: true, force: true });
    } catch (error) {
      warn(error);
    }
  }
}

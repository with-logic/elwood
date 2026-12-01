/** Recover private e2e homes abandoned by a worker (PRD §12, C-E2E-40). */

import { spawnSync } from "node:child_process";
import {
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { errnoCode } from "../../../src/core/errors.ts";
import { isNonnegativeSafeInteger, isRecord } from "../../../src/core/predicates.ts";
import { PS_PATH } from "../../../src/runtime/shutdown/process-table.ts";
import { writePrivateFileAtomic } from "../../../src/state/files.ts";
import { currentFileOwner, readPrivateFile } from "../../../src/state/private-read.ts";
import { type OwnedScratchPrefix, scratchOwnerMarkerName } from "./layout.ts";
import { protectedCliPaths } from "./protected-paths.ts";
import { scratchIsUnused } from "./unused.ts";

export { ownedScratchPrefixes, scratchOwnerMarkerName } from "./layout.ts";

// Owner probes return a single line. The marker cap bounds reads from stale temp directories.
const ownerProbeTimeoutMs = 5_000;
const ownerProbeMaxBytes = 4_096;
const markerMaxBytes = 4_096;
const maxSignalablePid = 0x7fffffff;
const startTimeFormat = /^\w{3} \w{3} {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/;

function nativeText(command: string, args: readonly string[]): string | undefined {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env: { LC_ALL: "C", TZ: "UTC" },
    timeout: ownerProbeTimeoutMs,
    maxBuffer: ownerProbeMaxBytes,
  });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

function processStart(pid: number): string | undefined {
  const startTime = nativeText(PS_PATH, ["-o", "lstart=", "-p", String(pid)]);
  return startTime !== undefined && startTimeFormat.test(startTime) ? startTime : undefined;
}

function localOwner() {
  const fileOwner = currentFileOwner();
  if (!fileOwner) return undefined;
  try {
    const host = hostname();
    const boot =
      process.platform === "linux"
        ? readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
        : nativeText("/usr/sbin/sysctl", ["-n", "kern.boottime"]);
    const pidNamespace = process.platform === "linux" ? readlinkSync("/proc/self/ns/pid") : null;
    const startTime = processStart(process.pid);
    if (!(host && boot && startTime)) return undefined;
    return { fileOwner, host, boot, pidNamespace, startTime };
  } catch {
    return undefined;
  }
}

const owner = localOwner();

export function markScratchOwner(dir: string): void {
  if (!owner) throw new Error("Could not verify the e2e scratch owner");
  const { host, boot, pidNamespace, startTime } = owner;
  const path = realpathSync(dir);
  const marker = JSON.stringify({
    dir: path,
    pid: process.pid,
    host,
    boot,
    pidNamespace,
    startTime,
  });
  if (Buffer.byteLength(marker) > markerMaxBytes)
    throw new Error("The e2e scratch marker is too large");
  writePrivateFileAtomic(join(path, scratchOwnerMarkerName), marker);
}

function ownerIsGone(pid: number, startTime: string): boolean {
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    return errnoCode(error) === "ESRCH";
  }
  // Unknown start time is not evidence of PID reuse.
  const observedStart = processStart(pid);
  return observedStart !== undefined && observedStart !== startTime;
}

function abandoned(
  scratchDir: string,
  realScratchPath: string,
  current: NonNullable<typeof owner>,
) {
  try {
    const entry = lstatSync(scratchDir, { bigint: true });
    if (
      !entry.isDirectory() ||
      entry.uid !== BigInt(current.fileOwner.uid) ||
      (entry.mode & 0o077n) !== 0n
    ) {
      return undefined;
    }
    const text = readPrivateFile(
      join(scratchDir, scratchOwnerMarkerName),
      current.fileOwner,
      (reason) => new Error(reason),
      markerMaxBytes,
    );
    if (text === undefined) return undefined;
    const marker: unknown = JSON.parse(text);
    if (!isRecord(marker)) return undefined;
    const { dir: recordedPath, pid, host, boot, pidNamespace, startTime } = marker;
    const sameContext =
      recordedPath === realScratchPath &&
      host === current.host &&
      boot === current.boot &&
      pidNamespace === current.pidNamespace;
    if (!sameContext) return undefined;
    const validPid = isNonnegativeSafeInteger(pid) && pid > 1 && pid <= maxSignalablePid;
    const validStartTime = typeof startTime === "string" && startTimeFormat.test(startTime);
    if (!(validPid && validStartTime && ownerIsGone(pid, startTime))) return undefined;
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
  let realRoot: string;
  let homes: string[];
  const protectedPaths: string[] = [];
  try {
    realRoot = realpathSync(root);
    homes = readdirSync(realRoot);
    for (const protectedPath of protectedCliPaths()) {
      protectedPaths.push(resolve(protectedPath));
      try {
        protectedPaths.push(realpathSync(protectedPath));
      } catch (error) {
        if (errnoCode(error) !== "ENOENT") return;
      }
    }
  } catch {
    return;
  }

  let warned = false;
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
    const before = abandoned(scratchDir, realScratchPath, owner);
    if (!before) continue;
    try {
      if (!scratchIsUnused(scratchDir, realScratchPath, owner.fileOwner.uid)) continue;
      const after = abandoned(scratchDir, realScratchPath, owner);
      if (after?.dev === before.dev && after.ino === before.ino && after.text === before.text) {
        rmSync(scratchDir, { recursive: true, force: true });
      }
    } catch {
      if (warned) continue;
      warned = true;
      try {
        writeSync(2, "Could not verify or reclaim abandoned e2e scratch.\n");
      } catch {
        // stderr may already be closed. Incomplete scans still retain their directory.
      }
    }
  }
}

/** Recover private e2e homes abandoned by a worker (PRD §12, C-E2E-03/23). */

import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { errnoCode } from "../../../src/core/errors.ts";
import { isNonnegativeSafeInteger, isRecord } from "../../../src/core/predicates.ts";
import { PS_PATH } from "../../../src/runtime/shutdown/process-table.ts";
import { writePrivateFileAtomic } from "../../../src/state/files.ts";
import { currentFileOwner, readPrivateFile } from "../../../src/state/private-read.ts";
import { developerCliPaths } from "./developer-paths.ts";
import { scratchIsUnused } from "./unused.ts";

export const ownedScratchPrefixes = {
  codexHome: "elwood_e2e_codex_home-",
  claudeConfig: "elwood_e2e_claude_config-",
} as const;
type OwnedScratchPrefix = (typeof ownedScratchPrefixes)[keyof typeof ownedScratchPrefixes];
export const scratchOwnerMarkerName = ".elwood-owner.json";
const startTimeFormat = /^\w{3} \w{3} {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/;

function nativeText(command: string, args: readonly string[]): string | undefined {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env: { LC_ALL: "C", TZ: "UTC" },
    timeout: 5_000,
    maxBuffer: 4_096,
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
    const namespace = process.platform === "linux" ? readlinkSync("/proc/self/ns/pid") : null;
    const startTime = processStart(process.pid);
    if (!(host && boot && startTime)) return undefined;
    return { fileOwner, host, boot, namespace, startTime };
  } catch {
    return undefined;
  }
}

const owner = localOwner();

export function markScratchOwner(dir: string): void {
  if (!owner) return;
  const { host, boot, namespace, startTime } = owner;
  const path = realpathSync(dir);
  const marker = { dir: path, pid: process.pid, host, boot, namespace, startTime };
  writePrivateFileAtomic(join(path, scratchOwnerMarkerName), JSON.stringify(marker));
}

function ownerIsGone(pid: number, startTime: string): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return errnoCode(error) === "ESRCH";
  }
  // Unknown start time is not evidence of PID reuse.
  const observedStart = processStart(pid);
  return observedStart !== undefined && observedStart !== startTime;
}

function abandoned(dir: string, path: string, current: NonNullable<typeof owner>) {
  try {
    const entry = lstatSync(dir, { bigint: true });
    if (
      !entry.isDirectory() ||
      entry.uid !== BigInt(current.fileOwner.uid) ||
      (entry.mode & 0o077n) !== 0n
    ) {
      return undefined;
    }
    const text = readPrivateFile(
      join(dir, scratchOwnerMarkerName),
      current.fileOwner,
      (reason) => new Error(reason),
      4_096,
    );
    if (text === undefined) return undefined;
    const marker: unknown = JSON.parse(text);
    if (!isRecord(marker)) return undefined;
    const { dir: recordedPath, pid, host, boot, namespace, startTime } = marker;
    if (
      recordedPath !== path ||
      host !== current.host ||
      boot !== current.boot ||
      namespace !== current.namespace ||
      !isNonnegativeSafeInteger(pid) ||
      pid <= 1 ||
      pid > 0x7fffffff ||
      typeof startTime !== "string" ||
      !startTimeFormat.test(startTime) ||
      !ownerIsGone(pid, startTime)
    )
      return undefined;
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
    for (const userPath of developerCliPaths()) {
      protectedPaths.push(resolve(userPath));
      try {
        protectedPaths.push(realpathSync(userPath));
      } catch (error) {
        if (errnoCode(error) !== "ENOENT") return;
      }
    }
  } catch {
    return;
  }

  for (const home of homes) {
    if (!prefixes.some((prefix) => home.startsWith(prefix))) continue;
    const path = join(realRoot, home);
    const dir = join(root, home);
    if (
      protectedPaths.some((userPath) => pathsOverlap(dir, userPath) || pathsOverlap(path, userPath))
    ) {
      continue;
    }
    const before = abandoned(dir, path, owner);
    if (!before) continue;
    try {
      if (!scratchIsUnused(dir, path)) continue;
      const after = abandoned(dir, path, owner);
      if (after?.dev === before.dev && after.ino === before.ino && after.text === before.text) {
        rmSync(dir, { recursive: true, force: true });
      }
    } catch {
      process.emitWarning(`Could not reclaim the abandoned e2e home ${JSON.stringify(dir)}`);
    }
  }
}

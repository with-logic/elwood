/** Identify the worker that owns an e2e fixture home (PRD §12, C-E2E-40). */

import { spawnSync } from "node:child_process";
import { readFileSync, readlinkSync } from "node:fs";
import { hostname } from "node:os";
import { errnoCode } from "../../../src/core/errors.ts";
import { isNonnegativeSafeInteger, isRecord } from "../../../src/core/predicates.ts";
import { PS_PATH } from "../../../src/runtime/shutdown/process-table.ts";
import { currentFileOwner } from "../../../src/state/private-read.ts";

// Each native owner probe returns one short line.
const ownerProbeTimeoutMs = 5_000;
const ownerProbeMaxBytes = 4_096;
const startTimeFormat = /^\w{3} \w{3} {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/;

function nativeText(
  command: typeof PS_PATH | "/usr/sbin/sysctl",
  args: readonly string[],
): string | undefined {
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

function validProcessStart(value: unknown): value is string {
  return typeof value === "string" && startTimeFormat.test(value);
}

/** Return this worker’s identity, or undefined if any required probe is inconclusive. */
export function localScratchOwner() {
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
    if (!(host && boot) || startTime === undefined) return undefined;
    return { fileOwner, host, boot, pidNamespace, startTime };
  } catch {
    return undefined;
  }
}

/** Detect a dead or reused PID. An inconclusive probe keeps the recorded owner live. */
export function ownerIsGone(pid: number, startTime: string, currentStartTime: string): boolean {
  if (pid === process.pid) return currentStartTime !== startTime;
  try {
    process.kill(pid, 0);
  } catch (error) {
    return errnoCode(error) === "ESRCH";
  }
  // Unknown start time is not evidence of PID reuse.
  const observedStart = processStart(pid);
  return observedStart !== undefined && observedStart !== startTime;
}

export type ScratchOwnerMarker = {
  readonly dir: string;
  readonly pid: number;
  readonly host: string;
  readonly boot: string;
  readonly pidNamespace: string | null;
  readonly startTime: string;
};

const maxSignalablePid = 0x7fffffff;

/** Validate the on-disk marker before trusting a process or directory identity. */
export function parseOwnerMarker(text: string): ScratchOwnerMarker | undefined {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) return undefined;
  const { dir, pid, host, boot, pidNamespace, startTime } = value;
  if (
    typeof dir !== "string" ||
    typeof host !== "string" ||
    typeof boot !== "string" ||
    !(pidNamespace === null || typeof pidNamespace === "string") ||
    !isNonnegativeSafeInteger(pid) ||
    pid <= 1 ||
    pid > maxSignalablePid ||
    !validProcessStart(startTime)
  )
    return undefined;
  return { dir, pid, host, boot, pidNamespace, startTime };
}

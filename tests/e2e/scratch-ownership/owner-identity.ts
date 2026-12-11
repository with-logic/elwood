/** Identify the worker that owns a private e2e scratch directory (PRD §12, C-E2E-40). */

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
    killSignal: "SIGKILL",
    maxBuffer: ownerProbeMaxBytes,
  });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

/** Snapshot the OS state and start time for one PID. An absent result means the probe was inconclusive. */
export function processIdentity(
  pid: number,
): { readonly stat: string; readonly startTime: string } | undefined {
  const text = nativeText(PS_PATH, ["-o", "stat=,lstart=", "-p", String(pid)]);
  const match = /^(\S+)\s+(.+)$/.exec(text ?? "");
  if (!(match?.[1] && validProcessStart(match[2]))) return undefined;
  return { stat: match[1], startTime: match[2] };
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
    const startTime = processIdentity(process.pid)?.startTime;
    if (!(host && boot) || startTime === undefined) return undefined;
    return { fileOwner, host, boot, pidNamespace, startTime };
  } catch {
    return undefined;
  }
}

/** Distinguish exit or PID reuse from an incomplete liveness probe. */
export function ownerLiveness(
  pid: number,
  startTime: string,
  currentStartTime?: string,
): "gone" | "live" | "unknown" {
  if (pid === process.pid && currentStartTime !== undefined) {
    return currentStartTime === startTime ? "live" : "gone";
  }
  try {
    process.kill(pid, 0);
  } catch (error) {
    return errnoCode(error) === "ESRCH" ? "gone" : "unknown";
  }
  const observed = processIdentity(pid);
  if (!observed) return "unknown";
  return observed.stat.startsWith("Z") || observed.startTime !== startTime ? "gone" : "live";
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

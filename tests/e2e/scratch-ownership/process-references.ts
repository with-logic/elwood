/** Check live command and launch-environment references to fixture homes (PRD §12, C-E2E-40). */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { errnoCode } from "../../../src/core/errors.ts";
import { PS_PATH } from "../../../src/runtime/shutdown/process-table.ts";

import { processHomePaths } from "./process-home-paths.ts";
import { ScratchScanFailure } from "./scan-failure.ts";

const scanProbe = "ELWOOD_E2E_PS_PROBE=visible";
const maxScanBytes = 64 * 1024 * 1024;

type Row = {
  readonly uid: number;
  readonly pid: number;
  readonly stat: string;
  readonly command: string;
};

function processTable(
  mac: boolean,
  timeoutMs: number,
  targets: readonly number[] = [],
): readonly Row[] {
  const selection = targets.length === 0 ? ["-A"] : ["-p", targets.join(",")];
  const result = spawnSync(
    PS_PATH,
    [...selection, mac ? "-Eww" : "-ww", "-o", "ruid=,pid=,stat=,command="],
    {
      encoding: "utf8",
      env: { LC_ALL: "C", ELWOOD_E2E_PS_PROBE: "visible" },
      timeout: timeoutMs,
      maxBuffer: maxScanBytes,
    },
  );
  if (
    targets.length !== 0 &&
    !result.error &&
    result.status === 1 &&
    result.stdout === "" &&
    result.stderr === ""
  )
    return []; // Every targeted process exited between reads.
  if (result.error || result.status !== 0 || result.stderr !== "") {
    throw new ScratchScanFailure("Could not complete the scratch process scan");
  }
  const rows = result.stdout
    .trimEnd()
    .split("\n")
    .map((line): Row => {
      const match = /^\s*(-?\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      if (!match) throw new ScratchScanFailure("Could not read a scratch process row");
      return { uid: Number(match[1]), pid: Number(match[2]), stat: match[3]!, command: match[4]! };
    });
  if (
    targets.length === 0 &&
    !rows.some((row) => row.pid === result.pid && (!mac || row.command.endsWith(scanProbe)))
  ) {
    throw new ScratchScanFailure("The scratch process scan did not include its own probe");
  }
  return rows.filter(({ stat }) => !stat.startsWith("Z"));
}

function readLinuxEnvironment(pid: number): string {
  try {
    return readFileSync(`/proc/${pid}/environ`, "utf8");
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ESRCH") return "";
    throw new ScratchScanFailure("Could not read a scratch process environment");
  }
}

function commandLineUnavailable({ command }: Row): boolean {
  // Darwin ps falls back to the parenthesized executable name if argv is unavailable.
  return /^\([^()]*\)$/.test(command);
}

export type ScratchPaths = {
  readonly scratchDir: string;
  readonly realScratchPath: string;
};

function within(parent: string, path: string): boolean {
  const offset = relative(parent, path);
  return offset !== ".." && !offset.startsWith(`..${sep}`);
}

/**
 * Return the canonical scratch paths with a live reference from one process snapshot.
 * Throw if a scan cannot verify the remaining paths within its millisecond probe bounds.
 * Process arguments and environment values are never included in diagnostics.
 */
export function liveScratchPaths(
  candidates: readonly ScratchPaths[],
  uid: number,
  timeoutMs: number,
): ReadonlySet<string> {
  const mac = process.platform === "darwin";
  if (
    mac &&
    candidates.some(({ scratchDir, realScratchPath }) =>
      [scratchDir, realScratchPath].some((path) => /[^\x20-\x7e]/.test(path)),
    )
  ) {
    throw new ScratchScanFailure(
      "The scratch path cannot be compared against escaped process rows",
    );
  }
  const live = new Set<string>();
  const mark = (text: string, aliases: readonly string[] = []) => {
    for (const { scratchDir, realScratchPath } of candidates) {
      if (
        text.includes(scratchDir) ||
        text.includes(realScratchPath) ||
        aliases.some((path) => within(realScratchPath, path))
      )
        live.add(realScratchPath);
    }
  };
  const rows = processTable(mac, timeoutMs);
  for (const { command } of rows) mark(command);
  const owned = rows.filter((row) => row.uid === uid);
  if (mac) {
    const missing = owned.filter(commandLineUnavailable).map(({ pid }) => pid);
    if (missing.length > 0) {
      const retried = processTable(true, timeoutMs, missing);
      if (retried.some(commandLineUnavailable))
        throw new ScratchScanFailure("Could not verify a live process environment");
      owned.push(...retried);
    }
  }
  for (const { pid, command } of owned) {
    if (live.size === candidates.length) break;
    const environment = mac ? command : readLinuxEnvironment(pid);
    mark(environment, processHomePaths(pid, environment, timeoutMs));
  }
  return live;
}

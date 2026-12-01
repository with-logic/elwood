/** Check live command and launch-environment references to fixture homes (PRD §12, C-E2E-40). */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { errnoCode } from "../../../src/core/errors.ts";
import { PS_PATH } from "../../../src/runtime/shutdown/process-table.ts";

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
  timeout: number,
  targets: readonly number[] = [],
): readonly Row[] {
  const selection = targets.length === 0 ? ["-A"] : ["-p", targets.join(",")];
  const result = spawnSync(
    PS_PATH,
    [...selection, mac ? "-Eww" : "-ww", "-o", "ruid=,pid=,stat=,command="],
    {
      encoding: "utf8",
      env: { LC_ALL: "C", ELWOOD_E2E_PS_PROBE: "visible" },
      timeout,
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
    throw new Error("Could not complete the scratch process scan");
  }
  const rows = result.stdout
    .trimEnd()
    .split("\n")
    .map((line): Row => {
      const match = /^\s*(-?\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      if (!match) throw new Error("Could not read a scratch process row");
      return { uid: Number(match[1]), pid: Number(match[2]), stat: match[3]!, command: match[4]! };
    });
  if (
    targets.length === 0 &&
    !rows.some((row) => row.pid === result.pid && (!mac || row.command.endsWith(scanProbe)))
  ) {
    throw new Error("The scratch process scan did not include its own probe");
  }
  return rows.filter(({ stat }) => !stat.startsWith("Z"));
}

function referencesLinuxEnvironment(pid: number, paths: readonly string[]): boolean {
  try {
    const environment = readFileSync(`/proc/${pid}/environ`);
    return paths.some((path) => environment.includes(path));
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ESRCH") return false;
    throw new Error("Could not read a scratch process environment");
  }
}

function missingArguments({ command }: Row): boolean {
  // Darwin ps falls back to the parenthesized executable name if argv is unavailable.
  return /^\([^()]*\)$/.test(command);
}

/** Probe the launch environment in memory. Process arguments and environments are never logged. */
export function processReferencesScratch(
  paths: readonly string[],
  uid: number,
  timeout: number,
): boolean {
  const mac = process.platform === "darwin";
  if (mac && paths.some((path) => /[^\x20-\x7e]/.test(path))) {
    throw new Error("The scratch path cannot be compared against escaped process rows");
  }
  const references = ({ command }: Row) => paths.some((path) => command.includes(path));
  const rows = processTable(mac, timeout);
  if (rows.some(references)) return true;
  const sameUser = rows.filter((row) => row.uid === uid);
  if (!mac) return sameUser.some(({ pid }) => referencesLinuxEnvironment(pid, paths));
  const missing = sameUser.filter(missingArguments).map(({ pid }) => pid);
  if (missing.length === 0) return false;
  const retried = processTable(true, timeout, missing);
  if (retried.some(missingArguments))
    throw new Error("Could not verify a live process environment");
  return retried.some(references);
}

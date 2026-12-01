/** Resolve launch environment aliases to actual private scratch paths (PRD §12, C-E2E-40). */

import { spawnSync } from "node:child_process";
import { readlinkSync, realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { errnoCode } from "../../../src/core/errors.ts";
import { homeVariables } from "../../../src/runtime/home-guard/index.ts";
import { ScratchScanFailure } from "./scan-failure.ts";

const scratchVariablePattern = [...homeVariables, "ELWOOD_E2E_RUN_DIR"].join("|");
const linuxHome = new RegExp(`^(?:${scratchVariablePattern})=(.*)$`, "s");
const darwinHomeStart = new RegExp(`(?:^| )(${scratchVariablePattern})=`, "g");
const darwinVariableStart = / [A-Za-z_][A-Za-z0-9_]*=/g;
// Darwin PATH_MAX caps pathname bytes. Allow that many UTF-16 code units, which
// cannot exclude a valid path on length alone and bounds ambiguous ps splits.
const darwinPathLimitCodeUnits = 1_024;

function darwinPathCandidates(text: string): string[] {
  const ends = [...text.matchAll(darwinVariableStart)].map((match) => match.index);
  ends.push(text.length);
  const paths: string[] = [];
  for (const match of text.matchAll(darwinHomeStart)) {
    const from = match.index + match[0].length;
    // ps joins environment entries with spaces; a literal " NAME=" can also
    // occur inside a pathname. Check each feasible boundary against the filesystem.
    for (const end of ends) {
      if (end < from) continue;
      if (end - from > darwinPathLimitCodeUnits) break;
      paths.push(text.slice(from, end));
    }
  }
  return paths;
}

function currentDirectory(pid: number, timeoutMs: number): string {
  if (process.platform === "linux") return readlinkSync(`/proc/${pid}/cwd`);
  const result = spawnSync("/usr/sbin/lsof", ["-a", "-d", "cwd", "-p", String(pid), "-Fn"], {
    encoding: "utf8",
    env: { LC_ALL: "C" },
    timeout: timeoutMs,
  });
  const paths = result.stdout?.split("\n").filter((line) => line.startsWith("n"));
  const path = paths?.[0]?.slice(1);
  if (result.error || result.status !== 0 || result.stderr !== "" || paths?.length !== 1 || !path)
    throw new ScratchScanFailure("Could not verify the process working directory");
  return path;
}

function stillExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errnoCode(error) !== "ESRCH";
  }
}

/** Resolve aliases to CLI homes, temp roots, and shared run directories. */
export function processScratchPathAliases(
  pid: number,
  text: string,
  timeoutMs: number,
): readonly string[] {
  const values =
    process.platform === "linux"
      ? text.split("\0").map((entry) => linuxHome.exec(entry)?.[1])
      : darwinPathCandidates(text);
  const paths: string[] = [];
  let cwd: string | undefined;
  for (const value of values) {
    if (!value) continue;
    let absolute = value;
    if (!isAbsolute(value)) {
      try {
        cwd ??= currentDirectory(pid, timeoutMs);
        absolute = resolve(cwd, value);
      } catch {
        if (!stillExists(pid)) return paths;
        throw new ScratchScanFailure("Could not verify the process working directory");
      }
    }
    try {
      paths.push(realpathSync(absolute));
    } catch (error) {
      const code = errnoCode(error);
      if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "ENAMETOOLONG")
        throw new ScratchScanFailure("Could not resolve a process scratch path");
    }
  }
  return paths;
}

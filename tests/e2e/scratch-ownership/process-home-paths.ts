/** Resolve launch environment aliases to actual private scratch paths (PRD §12, C-E2E-40). */

import { spawnSync } from "node:child_process";
import { readlinkSync, realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { errnoCode } from "../../../src/core/errors.ts";
import { ScratchScanFailure } from "./scan-failure.ts";

const homeKeys = "CODEX_HOME|CLAUDE_CONFIG_DIR|CLAUDE_CODE_TMPDIR|ELWOOD_E2E_RUN_DIR";
const linuxHome = new RegExp(`^(?:${homeKeys})=(.*)$`, "s");
const darwinHome = new RegExp(`(?:^| )(?:${homeKeys})=(.*?)(?= [A-Za-z_][A-Za-z0-9_]*=|$)`, "g");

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

/** Resolve supported CLI home aliases, retaining candidates if a live path is unverifiable. */
export function processHomePaths(pid: number, text: string, timeoutMs: number): readonly string[] {
  const values =
    process.platform === "linux"
      ? text.split("\0").map((entry) => linuxHome.exec(entry)?.[1])
      : [...text.matchAll(darwinHome)].map((match) => match[1]);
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
      if (errnoCode(error) !== "ENOENT")
        throw new ScratchScanFailure("Could not resolve a process home");
    }
  }
  return paths;
}

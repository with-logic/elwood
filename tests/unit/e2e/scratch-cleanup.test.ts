/** Exercise cleanup of a sandbox, a default CLI home and a swept project with real OS children (C-E2E-03). */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { fakeKeychain } from "../../helpers/fake-keychain.ts";
import { killIfCommandHas } from "../../helpers/process-liveness.ts";
import { tempDir } from "../../helpers/tmp.ts";

const worker = fileURLToPath(new URL("./fixtures/scratch-cleanup.mjs", import.meta.url));
type Mode = "sandbox" | "default" | "sweep" | "descendant" | "marker";
type Report = { dir: string; pids: number[] };

function readReport(file: string, root: string): Report {
  const entry = lstatSync(file);
  // The worker writes one path and at most two PIDs; it has exited before this read.
  if (!entry.isFile() || entry.size > 8192) throw new Error("Invalid scratch report file");
  const data: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (
    typeof data !== "object" ||
    data === null ||
    !("dir" in data) ||
    typeof data.dir !== "string" ||
    resolve(data.dir) !== data.dir ||
    dirname(data.dir) !== root ||
    !("pids" in data) ||
    !Array.isArray(data.pids)
  )
    throw new Error("Invalid scratch report fields");
  const pids: unknown[] = data.pids;
  if (
    pids.length < 1 ||
    pids.length > 2 ||
    new Set(pids).size !== pids.length ||
    !pids.every(
      (pid): pid is number =>
        typeof pid === "number" && Number.isInteger(pid) && pid > 1 && pid <= 0x7fff_ffff,
    )
  )
    throw new Error("Invalid scratch report PIDs");
  return { dir: data.dir, pids };
}

test("rejects invalid scratch reports before probing or signalling any PID", () => {
  const root = tempDir("elwood-test-scratch-report-");
  const file = join(root, "launched.json");
  const dir = join(root, "fixture");
  for (const data of [
    "{",
    JSON.stringify({ dir, pids: [42], padding: " ".repeat(8192) }),
    JSON.stringify({ dir: root, pids: [42] }),
    JSON.stringify({ dir, pids: [0] }),
    JSON.stringify({ dir, pids: [-42] }),
    JSON.stringify({ dir, pids: ["42"] }),
    JSON.stringify({ dir, pids: [42, 42] }),
    JSON.stringify({ dir, pids: [41, 42, 43] }),
  ]) {
    writeFileSync(file, data);
    expect(() => readReport(file, root)).toThrow();
  }
});

function live(pid: number): boolean {
  const state = spawnSync("/bin/ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" });
  if (state.status === 1 && !state.stdout.trim()) return false;
  if (state.status !== 0) throw new Error("Could not check the fixture's process state");
  return !state.stdout.trim().startsWith("Z");
}

const cases = [
  ["sandbox", "disposing the sandbox stops its daemon and updater"],
  ["default", "the default home stops its daemon and updater at exit"],
  ["sweep", "the file sweep stops a process left running from its project"],
  ["descendant", "stopping the directory reaches a reparented SIGTERM-resistant child"],
  ["marker", "marker cleanup stops the detached child after failure before PID capture"],
] satisfies [Mode, string][];

test.each(cases)("C-E2E-03 %s: %s", (mode, _description) => {
  const dir = realpathSync(tempDir("elwood-test-scratch-"));
  const marker = `elwood-cleanup-${randomUUID()}`;
  const home = tempDir("elwood-test-home-");
  const reportFile = join(home, "launched.json");
  const result = spawnSync(
    process.execPath,
    ["--no-warnings", "--test", "--test-isolation=none", worker],
    {
      env: {
        HOME: home,
        TMPDIR: dir,
        PATH: "/usr/bin:/bin",
        ELWOOD_E2E_SECURITY_BIN: fakeKeychain().bin,
        ELWOOD_SCRATCH_CASE: mode,
        ELWOOD_SCRATCH_MARKER: marker,
        ELWOOD_SCRATCH_REPORT: reportFile,
      },
      encoding: "utf8",
      timeout: 15_000,
      killSignal: "SIGKILL",
    },
  );
  let report: Report | undefined;
  try {
    if (existsSync(reportFile)) report = readReport(reportFile, dir);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    if (!report) throw new Error("The worker did not report its fixture processes");
    expect(report.pids).toHaveLength(mode === "sweep" ? 1 : 2);
    expect(report.pids.filter(live)).toEqual([]);
    expect(existsSync(report.dir)).toBe(false);
  } catch (error) {
    if (report) {
      const [parent] = report.pids;
      if ((mode === "descendant" || mode === "marker") && report.pids.length === 1 && parent) {
        // Readiness can fail before the worker reports the child. Only follow our marked parent.
        killIfCommandHas(parent, marker, () => {
          const children = spawnSync("/usr/bin/pgrep", ["-P", String(parent)], {
            encoding: "utf8",
          });
          if (children.status === 0)
            for (const child of children.stdout.trim().split(/\s+/))
              killIfCommandHas(Number(child), marker);
        });
      }
      for (const pid of report.pids) killIfCommandHas(pid, marker);
    }
    throw error;
  }
});

/** Exercise cleanup of a sandbox, a default CLI home and a swept project with real OS children (C-E2E-03). */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { fakeKeychain } from "../../helpers/fake-keychain.ts";
import { killIfCommandHas } from "../../helpers/process-liveness.ts";
import { tempDir } from "../../helpers/tmp.ts";

const worker = fileURLToPath(new URL("./fixtures/scratch-cleanup.mjs", import.meta.url));
type Report = { dir: string; pids: number[]; marker: string };

function live(pid: number): boolean {
  const state = spawnSync("/bin/ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" });
  if (state.status === 1 && !state.stdout.trim()) return false;
  if (state.status !== 0) throw new Error("Could not check the fixture's process state");
  return !state.stdout.trim().startsWith("Z");
}

test.each([
  ["sandbox", "disposing the sandbox stops its daemon and updater"],
  ["default", "the default home stops its daemon and updater at exit"],
  ["sweep", "the file sweep stops a process left running from its project"],
  ["descendant", "stopping the directory reaches a reparented SIGTERM-resistant child"],
  ["marker", "marker cleanup stops the detached child after failure before PID capture"],
])("C-E2E-03 %s: %s", (mode) => {
  const dir = tempDir("elwood-test-scratch-");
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
        ELWOOD_SCRATCH_REPORT: reportFile,
      },
      encoding: "utf8",
      timeout: 15_000,
      killSignal: "SIGKILL",
    },
  );
  const report: Report | undefined = existsSync(reportFile)
    ? JSON.parse(readFileSync(reportFile, "utf8"))
    : undefined;
  try {
    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    if (!report) throw new Error("The worker did not report its fixture processes");
    expect(report.pids.filter(live)).toEqual([]);
    expect(existsSync(report.dir)).toBe(false);
  } catch (error) {
    if (report) {
      const [parent] = report.pids;
      if ((mode === "descendant" || mode === "marker") && report.pids.length === 1 && parent) {
        // Readiness can fail before the worker reports the child. Only follow our marked parent.
        killIfCommandHas(parent, report.marker, () => {
          const children = spawnSync("/usr/bin/pgrep", ["-P", String(parent)], {
            encoding: "utf8",
          });
          if (children.status === 0)
            for (const child of children.stdout.trim().split(/\s+/))
              killIfCommandHas(Number(child), report.marker);
        });
      }
      for (const pid of report.pids) killIfCommandHas(pid, report.marker);
    }
    throw error;
  }
});

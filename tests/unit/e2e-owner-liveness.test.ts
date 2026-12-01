/** Distinguish dead workers from inconclusive owner probes (PRD §12, C-E2E-40). */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { scratchOwnerMarkerName } from "../e2e/scratch-ownership/layout.ts";
import {
  abandonHome,
  afterQuietPeriod,
  childEnv,
  startAndExit,
} from "../helpers/e2e-codex-owner.ts";
import { tempDir } from "../helpers/tmp.ts";

const pid = process.pid;
const probe = `
  import probeCommands from "node:child_process";
  import { syncBuiltinESMExports } from "node:module";
  const spawn = probeCommands.spawnSync;
  const signal = process.kill.bind(process);
`;

function withExistingPid(home: string): void {
  const markerPath = join(home, scratchOwnerMarkerName);
  const marker: unknown = JSON.parse(readFileSync(markerPath, "utf8"));
  const startTime = execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    env: { LC_ALL: "C", TZ: "UTC" },
  }).trim();
  writeFileSync(markerPath, JSON.stringify({ ...(marker as object), pid, startTime }));
}

test.each([
  { state: "unreaped zombie", override: "result.stdout.replace(/^\\s*\\S+/, 'Z')", gone: true },
  { state: "unavailable ps", override: "''", gone: false },
  { state: "signal permission denied", override: null, gone: false },
])("C-E2E-40 handles an owner with $state and warns only on uncertainty", ({ override, gone }) => {
  const env = childEnv(tempDir("e2e-codex-owner-state-"));
  const homes = Array.from({ length: gone ? 1 : 2 }, () => abandonHome(env));
  for (const home of homes) withExistingPid(home);
  const dead = gone ? undefined : abandonHome(env);
  // No process holds these fixture paths open. Descriptor detection is exercised
  // by the live scratch-reference suite. Keep the real PID and environment scans.
  const openFiles = `
    import { realpathSync } from "node:fs";
    import { dirname } from "node:path";
    const fixtureRoot = realpathSync(process.env.TMPDIR);
    probeCommands.spawnSync = (path, args, options) => {
      if (path.endsWith("/lsof") && args[1] === "+D" && dirname(args[2]) === fixtureRoot)
        return { status: 1, stdout: "", stderr: "" };
      return spawn(path, args, options);
    };
    const scan = probeCommands.spawnSync;
    syncBuiltinESMExports();
  `;
  const injection = override
    ? `
      probeCommands.spawnSync = (path, args, options) => {
        const result = scan(path, args, options);
        if (path === "/bin/ps" && args.includes("stat=,lstart=") && args.includes("${pid}")) {
          result.stdout = ${override};
        }
        return result;
      };
      syncBuiltinESMExports();
    `
    : `
      process.kill = (pid, sig) => {
        if (pid === ${pid} && sig === 0) {
          throw Object.assign(new Error("private probe canary"), { code: "EPERM" });
        }
        return signal(pid, sig);
      };
    `;
  const run = startAndExit(env, { prelude: afterQuietPeriod + probe + openFiles + injection });
  expect(run.status, run.error?.message ?? run.stderr).toBe(0);
  expect(homes.filter(existsSync)).toHaveLength(gone ? 0 : 2);
  if (dead) expect(existsSync(dead)).toBe(false);
  expect(run.stderr.trim()).toBe(
    gone
      ? ""
      : "Could not verify or reclaim abandoned e2e scratch. Could not verify the scratch owner.",
  );
});

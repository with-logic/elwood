/** Recover an abandoned root allocated by the native Claude loopback caller (PRD §12, C-E2E-40). */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import { expect, test } from "vitest";
import { scratchOwnerMarkerName } from "../e2e/scratch-ownership/layout.ts";
import {
  afterQuietPeriod,
  fixtureClosedFilesPrelude,
} from "../helpers/e2e-fixture-environments.ts";
import { tempDir } from "../helpers/tmp.ts";

const fixture = new URL("../e2e/claude-loopback-session.ts", import.meta.url).href;

test.skipIf(process.platform !== "darwin")(
  "C-E2E-40 the native Claude loopback caller marks and reclaims the short root",
  () => {
    const shortRoot = realpathSync(tempDir("loopback-caller-recovery-"));
    const workerTmp = tempDir("loopback-caller-worker-");
    const run = (abandon: boolean) =>
      spawnSync(
        process.execPath,
        [
          "--no-warnings",
          "--input-type=module",
          "-e",
          `
          import fs from "node:fs";
          import { createServer } from "node:http";
          import { syncBuiltinESMExports } from "node:module";
          import { dirname, join } from "node:path";
          ${afterQuietPeriod}
          ${fixtureClosedFilesPrelude(shortRoot)}
          const shortRoot = ${JSON.stringify(shortRoot)};
          const canonical = fs.realpathSync;
          fs.realpathSync = (path, ...args) => canonical(path === "/tmp" ? shortRoot : path, ...args);
          const mkdir = fs.mkdirSync;
          fs.mkdirSync = (path, ...args) => {
            if (typeof path === "string" && dirname(dirname(path)) === shortRoot && path.endsWith("/home")) {
              const root = dirname(path);
              const marker = JSON.parse(fs.readFileSync(join(root, ${JSON.stringify(scratchOwnerMarkerName)}), "utf8"));
              if (marker.pid !== process.pid || marker.dir !== root) throw new Error("wrong loopback owner");
              fs.writeSync(1, root + "\\n");
              if (${abandon}) process.kill(process.pid, "SIGKILL");
              throw new Error("stop before starting a native CLI");
            }
            return mkdir(path, ...args);
          };
          syncBuiltinESMExports();
          const { openClaudeLoopback } = await import(${JSON.stringify(fixture)});
          try {
            await openClaudeLoopback(createServer(), { binary: "/bin/sh", release: "fixture" });
            throw new Error("loopback fixture reached CLI launch");
          } catch (error) {
            if (error.message !== "stop before starting a native CLI") throw error;
          }
        `,
        ],
        { env: { ...process.env, TMPDIR: workerTmp }, encoding: "utf8", timeout: 10_000 },
      );

    const abandoned = run(true);
    expect(abandoned.signal, abandoned.error?.message ?? abandoned.stderr).toBe("SIGKILL");
    const root = abandoned.stdout.trim();
    expect(dirname(root)).toBe(shortRoot);
    expect(existsSync(root)).toBe(true);

    const next = run(false);
    expect(next.status, next.error?.message ?? next.stderr).toBe(0);
    expect(next.stderr).toBe("");
    expect(dirname(next.stdout.trim())).toBe(shortRoot);
    expect(readdirSync(shortRoot)).toEqual([]);
    expect(readdirSync(workerTmp)).toEqual([]);
  },
);

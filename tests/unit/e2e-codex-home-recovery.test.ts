/** Signal-death recovery for a default e2e Codex home (PRD §12, C-E2E-40). */
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  scratchOwnerMarkerName as markerName,
  ownedScratchPrefixes,
} from "../e2e/scratch-ownership/layout.ts";
import {
  parseOwnerMarker,
  type ScratchOwnerMarker,
} from "../e2e/scratch-ownership/owner-identity.ts";
import {
  abandonHome,
  afterQuietPeriod,
  childArgs,
  childEnv,
  startAndExit,
} from "../helpers/e2e-codex-owner.ts";
import { fixtureClosedFilesPrelude } from "../helpers/e2e-fixture-environments.ts";
import { tempDir } from "../helpers/tmp.ts";

const prefix = ownedScratchPrefixes.codexHome;
const afterQuietWithClosedFiles = afterQuietPeriod + fixtureClosedFilesPrelude();

test("C-E2E-40 recovery keeps a running worker's home and a recently abandoned home", async () => {
  const tmp = tempDir("e2e-codex-live-");
  const env = childEnv(tmp);
  const owner = spawn(process.execPath, childArgs({ body: "setInterval(() => {}, 1000);" }), {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(owner, "close");
  let reportedHome: string | undefined;
  try {
    const ready = once(owner.stdout, "data").then(([chunk]) => String(chunk).trim());
    const home = await Promise.race([
      ready,
      closed.then(([status]) => {
        throw new Error(`owner exited ${status} before reporting its home`);
      }),
    ]);
    reportedHome = home;
    const next = startAndExit(env, { prelude: afterQuietWithClosedFiles });
    expect(next.status, next.error?.message ?? next.stderr).toBe(0);
    expect(existsSync(home)).toBe(true);
  } finally {
    owner.kill("SIGKILL");
    await closed;
  }
  expect(readdirSync(tmp)).toHaveLength(1);
  const afterDeath = startAndExit(env, { prelude: fixtureClosedFilesPrelude() });
  expect(afterDeath.status, afterDeath.stderr).toBe(0);
  expect(existsSync(reportedHome!)).toBe(true);
  const afterQuiet = startAndExit(env, { prelude: afterQuietWithClosedFiles });
  expect(afterQuiet.status, afterQuiet.stderr).toBe(0);
  expect(readdirSync(tmp), afterQuiet.stderr).toEqual([]);
});

function readMarker(dir: string): ScratchOwnerMarker {
  const marker = parseOwnerMarker(readFileSync(join(dir, markerName), "utf8"));
  if (!marker) throw new Error("fixture reported an invalid ownership marker");
  return marker;
}

function writeMarker(dir: string, marker: Record<string, unknown>): void {
  writeFileSync(join(dir, markerName), JSON.stringify(marker), { mode: 0o600 });
}

test("C-E2E-40 recovery keeps ownerless, malformed, foreign, and symlinked homes", () => {
  const tmp = realpathSync(tempDir("e2e-codex-unverified-"));
  const env = childEnv(tmp);
  const abandoned = abandonHome(env);
  const marker = readMarker(abandoned);

  const ownerless = mkdtempSync(join(tmp, prefix));
  const malformed = mkdtempSync(join(tmp, prefix));
  writeFileSync(join(malformed, markerName), "{", { mode: 0o600 });
  const protectedDirs = [ownerless, malformed];
  for (const override of [
    { pid: -1 },
    { startTime: "unreadable" },
    { dir: abandoned },
    { host: "foreign.invalid" },
    { boot: "different-boot" },
    { pidNamespace: "pid:[42]" },
  ]) {
    const dir = mkdtempSync(join(tmp, prefix));
    writeMarker(dir, { ...marker, dir, ...override });
    protectedDirs.push(dir);
  }

  const linkedDir = join(tmp, `${prefix}linked`);
  const dirTarget = join(tmp, "directory-target");
  mkdirSync(dirTarget, { mode: 0o700 });
  const directoryMarker = { ...marker, dir: linkedDir };
  writeMarker(dirTarget, directoryMarker);
  symlinkSync(dirTarget, linkedDir);
  const linkedMarker = mkdtempSync(join(tmp, prefix));
  const markerTarget = join(tmp, "marker-target.json");
  const targetMarker = JSON.stringify({ ...marker, dir: linkedMarker });
  writeFileSync(markerTarget, targetMarker, { mode: 0o600 });
  symlinkSync(markerTarget, join(linkedMarker, markerName));

  const next = startAndExit(env, { prelude: afterQuietWithClosedFiles });
  expect(next.status, next.error?.message ?? next.stderr).toBe(0);
  expect(existsSync(abandoned), next.stderr).toBe(false);
  for (const dir of [...protectedDirs, linkedMarker]) expect(existsSync(dir), dir).toBe(true);
  expect(lstatSync(linkedDir).isSymbolicLink()).toBe(true);
  expect(lstatSync(join(linkedMarker, markerName)).isSymbolicLink()).toBe(true);
  expect(readMarker(dirTarget)).toEqual(directoryMarker);
  expect(readFileSync(markerTarget, "utf8")).toBe(targetMarker);
});

test("C-E2E-40 recovery distinguishes a reused PID from the original owner", () => {
  const tmp = tempDir("e2e-codex-reused-pid-");
  const env = childEnv(tmp);
  const abandoned = abandonHome(env);
  writeMarker(abandoned, {
    ...readMarker(abandoned),
    pid: process.pid,
    startTime: "Sun Jan  1 00:00:00 2023",
  });
  const next = startAndExit(env, { prelude: afterQuietWithClosedFiles });
  expect(next.status, next.error?.message ?? next.stderr).toBe(0);
  expect(existsSync(abandoned), next.stderr).toBe(false);
});

test("C-E2E-40 recovery excludes a home configured as the user's home", () => {
  const tmp = tempDir("e2e-codex-protected-");
  const home = abandonHome(childEnv(tmp));
  const alias = join(tempDir("e2e-codex-user-alias-"), "home");
  symlinkSync(home, alias);
  const next = startAndExit(childEnv(tmp, alias), { prelude: afterQuietWithClosedFiles });

  expect(next.status, next.error?.message ?? next.stderr).toBe(0);
  expect(existsSync(join(home, "synthetic-state"))).toBe(true);
});

test.each([
  ".codex",
  ".claude",
])("C-E2E-40 recovery keeps the default %s alias with a configured Codex home", (defaultHome) => {
  const tmp = tempDir("e2e-codex-default-alias-");
  const home = abandonHome(childEnv(tmp));
  const parentHome = tempDir("e2e-codex-user-parent-");
  symlinkSync(home, join(parentHome, defaultHome));
  const env = { ...childEnv(tmp), HOME: parentHome };
  const next = startAndExit(env, { prelude: afterQuietWithClosedFiles });
  expect(next.status, next.error?.message ?? next.stderr).toBe(0);
  expect(existsSync(join(home, "synthetic-state"))).toBe(true);
});

test("C-E2E-40 recovery retains a valid home whose owner status is unknown", () => {
  const env = childEnv(tempDir("e2e-codex-inconclusive-owner-"));
  const home = abandonHome(env);
  const marker = readMarker(home);
  const fault = `
    const originalKill = process.kill;
    process.kill = (pid, signal) => {
      if (pid === ${marker.pid} && signal === 0) {
        throw Object.assign(new Error("fixture cannot verify the owner"), { code: "EPERM" });
      }
      return originalKill(pid, signal);
    };
  `;
  const next = startAndExit(env, { prelude: afterQuietWithClosedFiles + fault });
  expect(next.status, next.error?.message ?? next.stderr).toBe(0);
  expect(existsSync(home)).toBe(true);
});

test("C-E2E-40 recovery recognizes when the sweeping process reused the owner PID", () => {
  const env = childEnv(tempDir("e2e-codex-reused-own-pid-"));
  const home = abandonHome(env);
  const rewrite = `
    const { readFileSync, readdirSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = process.env.TMPDIR;
    const path = join(root, readdirSync(root)[0], ${JSON.stringify(markerName)});
    const marker = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({
      ...marker, pid: process.pid, startTime: "Sun Jan  1 00:00:00 2023",
    }), { mode: 0o600 });
  `;
  const next = startAndExit(env, { prelude: afterQuietWithClosedFiles + rewrite });
  expect(next.status, next.error?.message ?? next.stderr).toBe(0);
  expect(existsSync(home), next.stderr).toBe(false);
});

/** Signal-death recovery for a default e2e Codex home (PRD §12, C-E2E-03). */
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
  abandonHome,
  afterQuietPeriod,
  childArgs,
  childEnv,
  startAndExit,
} from "../helpers/e2e-codex-owner.ts";
import { tempDir } from "../helpers/tmp.ts";

const prefix = "elwood_e2e_codex_home-";
const markerName = ".elwood-owner.json";

test("C-E2E-03 recovery keeps a running worker's home and a recently abandoned home", async () => {
  const tmp = tempDir("e2e-codex-live-");
  const env = childEnv(tmp);
  const owner = spawn(process.execPath, childArgs("setInterval(() => {}, 1000);"), {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(owner, "close");
  try {
    const ready = once(owner.stdout, "data").then(([chunk]) => String(chunk).trim());
    const home = await Promise.race([
      ready,
      closed.then(([status]) => {
        throw new Error(`owner exited ${status} before reporting its home`);
      }),
    ]);
    const next = startAndExit(env, "", afterQuietPeriod);
    expect(next.status, next.stderr).toBe(0);
    expect(existsSync(home)).toBe(true);
  } finally {
    owner.kill("SIGKILL");
    await closed;
  }
  expect(readdirSync(tmp)).toHaveLength(1);
  const afterDeath = startAndExit(env);
  expect(afterDeath.status, afterDeath.stderr).toBe(0);
  expect(readdirSync(tmp)).toHaveLength(1);
  const afterQuiet = startAndExit(env, "", afterQuietPeriod);
  expect(afterQuiet.status, afterQuiet.stderr).toBe(0);
  expect(readdirSync(tmp)).toEqual([]);
});

function readMarker(dir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, markerName), "utf8")) as Record<string, unknown>;
}

function writeMarker(dir: string, marker: Record<string, unknown>): void {
  writeFileSync(join(dir, markerName), JSON.stringify(marker), { mode: 0o600 });
}

test("C-E2E-03 recovery keeps ownerless, malformed, foreign, and symlinked homes", () => {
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
    { namespace: "pid:[42]" },
  ]) {
    const dir = mkdtempSync(join(tmp, prefix));
    writeMarker(dir, { ...marker, dir, ...override });
    protectedDirs.push(dir);
  }

  const linkedDir = join(tmp, `${prefix}linked`);
  const dirTarget = join(tmp, "directory-target");
  mkdirSync(dirTarget, { mode: 0o700 });
  writeMarker(dirTarget, { ...marker, dir: linkedDir });
  symlinkSync(dirTarget, linkedDir);
  const linkedMarker = mkdtempSync(join(tmp, prefix));
  const markerTarget = join(tmp, "marker-target.json");
  writeFileSync(markerTarget, JSON.stringify({ ...marker, dir: linkedMarker }), { mode: 0o600 });
  symlinkSync(markerTarget, join(linkedMarker, markerName));

  const next = startAndExit(env, "", afterQuietPeriod);
  expect(next.status, next.stderr).toBe(0);
  expect(existsSync(abandoned)).toBe(false);
  for (const dir of [...protectedDirs, linkedMarker]) expect(existsSync(dir), dir).toBe(true);
  expect(lstatSync(linkedDir).isSymbolicLink()).toBe(true);
  expect(lstatSync(join(linkedMarker, markerName)).isSymbolicLink()).toBe(true);
});

test("C-E2E-03 recovery distinguishes a reused PID from the original owner", () => {
  const tmp = tempDir("e2e-codex-reused-pid-");
  const env = childEnv(tmp);
  const abandoned = abandonHome(env);
  writeMarker(abandoned, {
    ...readMarker(abandoned),
    pid: process.pid,
    startTime: "Sun Jan  1 00:00:00 2023",
  });
  const next = startAndExit(env, "", afterQuietPeriod);
  expect(next.status, next.stderr).toBe(0);
  expect(existsSync(abandoned)).toBe(false);
});

test("C-E2E-03 recovery excludes a home configured as the user's home", () => {
  const tmp = tempDir("e2e-codex-protected-");
  const home = abandonHome(childEnv(tmp));
  const alias = join(tempDir("e2e-codex-user-alias-"), "home");
  symlinkSync(home, alias);
  const next = startAndExit(childEnv(tmp, alias), "", afterQuietPeriod);

  expect(next.status, next.stderr).toBe(0);
  expect(existsSync(join(home, "synthetic-state"))).toBe(true);
});

test.each([
  ".codex",
  ".claude",
])("C-E2E-22 C-E2E-23 recovery keeps the default %s alias with a configured Codex home", (defaultHome) => {
  const tmp = tempDir("e2e-codex-default-alias-");
  const home = abandonHome(childEnv(tmp));
  const parentHome = tempDir("e2e-codex-user-parent-");
  symlinkSync(home, join(parentHome, defaultHome));
  const next = startAndExit({ ...childEnv(tmp), HOME: parentHome }, "", afterQuietPeriod);
  expect(next.status, next.stderr).toBe(0);
  expect(existsSync(join(home, "synthetic-state"))).toBe(true);
});

test.each([
  "command",
  "descriptor",
] as const)("C-E2E-03 recovery keeps a home a live process references by %s", async (reference) => {
  const tmp = tempDir("e2e-codex-process-");
  const env = childEnv(tmp);
  const abandoned = abandonHome(env);
  const args = [
    "--input-type=module",
    "-e",
    `import { openSync } from "node:fs";
     if (process.argv[1] === undefined) openSync(process.env["ELWOOD_FIXTURE_FILE"], "r");
     console.log("ready");
     setInterval(() => {}, 1000);`,
    ...(reference === "command" ? [abandoned] : []),
  ];
  const owned = spawn(process.execPath, args, {
    env: { ...process.env, ELWOOD_FIXTURE_FILE: join(abandoned, "synthetic-state") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(owned, "close");
  try {
    await Promise.race([
      once(owned.stdout, "data"),
      closed.then(([status]) => {
        throw new Error(`fixture exited ${status} before reaching ready`);
      }),
    ]);
    const next = startAndExit(env, "", afterQuietPeriod);
    expect(next.status, next.stderr).toBe(0);
    expect(existsSync(abandoned)).toBe(true);
    expect(owned.signalCode).toBeNull();
  } finally {
    if (owned.exitCode === null && owned.signalCode === null) owned.kill("SIGKILL");
    await closed;
  }
  const swept = startAndExit(env, "", afterQuietPeriod);
  expect(swept.status, swept.stderr).toBe(0);
  expect(existsSync(abandoned)).toBe(false);
});

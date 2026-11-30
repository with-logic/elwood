/** Signal-death recovery for a default e2e Codex home (PRD §12, C-E2E-03). */
import { spawn, spawnSync } from "node:child_process";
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
import { tempDir } from "../helpers/tmp.ts";

const prefix = "elwood_e2e_codex_home-";
const markerName = ".elwood-owner.json";
const homeModule = new URL("../e2e/codex-home.ts", import.meta.url).href;

function childEnv(tmpdir: string, userHome = tempDir("e2e-codex-user-")): NodeJS.ProcessEnv {
  return { ...process.env, TMPDIR: tmpdir, ELWOOD_E2E_USER_CODEX_HOME: userHome };
}

function childArgs(body = "", prelude = ""): readonly string[] {
  return [
    "--no-warnings",
    "--input-type=module",
    "-e",
    `${prelude}
     const { defaultCodexHome } = await import(${JSON.stringify(homeModule)});
     console.log(defaultCodexHome);
     ${body}`,
  ];
}

function startAndExit(env: NodeJS.ProcessEnv, body?: string, prelude?: string) {
  return spawnSync(process.execPath, childArgs(body, prelude), {
    env,
    encoding: "utf8",
    timeout: 10_000,
  });
}

function abandonHome(env: NodeJS.ProcessEnv): string {
  const dieWithFixture = `
    const { writeFileSync } = await import("node:fs");
    writeFileSync(defaultCodexHome + "/synthetic-state", "fixture");
    process.kill(process.pid, "SIGKILL");
  `;
  const owner = startAndExit(env, dieWithFixture);
  if (owner.error) throw owner.error;
  if (owner.signal !== "SIGKILL") throw new Error(`owner did not die by SIGKILL: ${owner.stderr}`);
  const abandoned = owner.stdout.trim();
  if (!existsSync(join(abandoned, "synthetic-state"))) throw new Error("owner left no fixture");
  return abandoned;
}

test("C-E2E-03 recovery keeps a running worker's home until it dies by signal", async () => {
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
    const next = startAndExit(env);
    expect(next.status, next.stderr).toBe(0);
    expect(existsSync(home)).toBe(true);
  } finally {
    owner.kill("SIGKILL");
    await closed;
  }
  expect(readdirSync(tmp)).toHaveLength(1);
  const afterDeath = startAndExit(env);
  expect(afterDeath.status, afterDeath.stderr).toBe(0);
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

  const next = startAndExit(env);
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
  const next = startAndExit(env);
  expect(next.status, next.stderr).toBe(0);
  expect(existsSync(abandoned)).toBe(false);
});

test("C-E2E-03 recovery excludes a home configured as the user's home", () => {
  const tmp = tempDir("e2e-codex-protected-");
  const home = abandonHome(childEnv(tmp));
  const alias = join(tempDir("e2e-codex-user-alias-"), "home");
  symlinkSync(home, alias);
  const next = startAndExit(childEnv(tmp, alias));

  expect(next.status, next.stderr).toBe(0);
  expect(existsSync(join(home, "synthetic-state"))).toBe(true);
});

test("C-E2E-03 recovery keeps a home when a process from it cannot be stopped", async () => {
  const tmp = tempDir("e2e-codex-process-");
  const env = childEnv(tmp);
  const abandoned = abandonHome(env);
  const program = join(abandoned, "stay.mjs");
  writeFileSync(program, 'console.log("ready"); setInterval(() => {}, 1000);');
  const owned = spawn(process.execPath, [program], { stdio: ["ignore", "pipe", "pipe"] });
  const closed = once(owned, "close");
  try {
    await Promise.race([
      once(owned.stdout, "data"),
      closed.then(([status]) => {
        throw new Error(`fixture exited ${status} before reaching ready`);
      }),
    ]);
    expect(owned.pid).toBeDefined();
    const refuseStop = `
      const kill = process.kill.bind(process);
      process.kill = (pid, signal) => {
        if (pid === ${owned.pid} && signal !== 0) throw new Error("fixture refuses to stop");
        return kill(pid, signal);
      };
      process.on("warning", ({ message }) => console.error(message));
    `;
    const refused = startAndExit(env, "", refuseStop);
    expect(refused.status, refused.stderr).toBe(0);
    expect(refused.stderr).toContain("Could not reclaim the abandoned e2e Codex home");
    expect(existsSync(abandoned)).toBe(true);
    const swept = startAndExit(env);
    expect(swept.status, swept.stderr).toBe(0);
    expect(existsSync(abandoned)).toBe(false);
    expect(await closed).toEqual([null, "SIGTERM"]);
  } finally {
    if (owned.exitCode === null && owned.signalCode === null) owned.kill("SIGKILL");
    await closed;
  }
});

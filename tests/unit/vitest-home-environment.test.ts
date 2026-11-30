/** Vitest home isolation across setup and teardown callbacks (PRD §12). */

import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import { tempDir } from "../helpers/tmp.ts";

const environmentPath = new URL("../helpers/test-environment.ts", import.meta.url).href;
// A hung subprocess should fail the test instead of blocking its worker.
const CHILD_HANG_TIMEOUT_MS = 10_000;

function runWithSyntheticHomes(script: string) {
  const root = tempDir("vitest-home-environment-");
  const codexHome = join(root, "user-codex");
  const scratch = join(root, "tmp");
  mkdirSync(join(codexHome, "tmp"), { recursive: true });
  mkdirSync(scratch);
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const environmentPath = ${JSON.stringify(environmentPath)};\n${script}`,
    ],
    {
      encoding: "utf8",
      env: { HOME: root, CODEX_HOME: codexHome, TMPDIR: scratch },
      stdio: "pipe",
      timeout: CHILD_HANG_TIMEOUT_MS,
    },
  );
}

test("a reused Vitest worker protects its original Codex home across file setup", () => {
  runWithSyntheticHomes(`
    import assert from "node:assert/strict";
    import { existsSync, readdirSync } from "node:fs";
    import { join } from "node:path";
    const originalCodexHome = process.env.CODEX_HOME;
    const workerGlobal = { console: {} };
    const first = (await import(environmentPath)).default;
    const firstSetup = await first.setup(workerGlobal, {});
    const firstHome = process.env.HOME;
    await firstSetup.teardown(workerGlobal);
    assert.equal(existsSync(firstHome), false);

    // Re-evaluate the environment module as file isolation can reset its module registry.
    const next = (await import(environmentPath + "?next-file")).default;
    process.env.TMPDIR = join(originalCodexHome, "tmp");
    await assert.rejects(async () => {
      const nextSetup = await next.setup(workerGlobal, {});
      await nextSetup.teardown(workerGlobal);
    }, /inside the user's Codex home/);
    assert.deepEqual(readdirSync(process.env.TMPDIR), []);
    assert.deepEqual(workerGlobal.console, {});
  `);
});

test.each([
  { title: "removes the allocated home", failRemoval: false },
  { title: "preserves the setup error", failRemoval: true },
])("a failed Vitest home setup $title", ({ failRemoval }) => {
  runWithSyntheticHomes(`
    import assert from "node:assert/strict";
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { basename } from "node:path";
    const environment = (await import(environmentPath)).default;
    const workerGlobal = { console: {} };
    const failure = new Error("could not create .codex");
    const mkdir = fs.mkdirSync;
    fs.mkdirSync = (path, ...args) => {
      if (basename(path) === ".codex") throw failure;
      return mkdir(path, ...args);
    };
    if (${failRemoval}) fs.rmSync = () => { throw new Error("could not remove the home"); };
    syncBuiltinESMExports();

    await assert.rejects(async () => environment.setup(workerGlobal, {}), error => error === failure);
    assert.equal(fs.readdirSync(process.env.TMPDIR).length, ${failRemoval ? 1 : 0});
    assert.deepEqual(workerGlobal.console, {});
  `);
});

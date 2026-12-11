/** Cancel the PRD §12 command during install and during a real child-process worker tree. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { killIfCommandHas, processRows } from "../helpers/process-liveness.ts";

const repo = new URL("../../", import.meta.url);

async function until(check) {
  const limit = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() >= limit) throw new Error("The canary fixture missed its deadline.");
    await delay(40);
  }
}

for (const [phase, signal, code] of [
  ["install", "SIGINT", 130],
  ["worker", "SIGTERM", 143],
]) {
  test(`direct ${signal} during ${phase} stops its process group and removes the private root`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "ew-cancel-"));
    const helpers = join(dir, "tests/e2e/canary");
    mkdirSync(helpers, { recursive: true });
    t.after(() => {
      for (const name of ["active", "detached"]) {
        const file = join(dir, name);
        if (existsSync(file)) killIfCommandHas(Number(readFileSync(file, "utf8")), dir);
      }
      rmSync(dir, { recursive: true, force: true });
    });
    cpSync(new URL("scripts/canary", repo), join(dir, "scripts/canary"), { recursive: true });
    symlinkSync(fileURLToPath(new URL("src", repo)), join(dir, "src"));
    symlinkSync(
      fileURLToPath(new URL("tests/e2e/scratch-processes.ts", repo)),
      join(helpers, "../scratch-processes.ts"),
    );
    writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(
      join(helpers, "cases.ts"),
      'export const canaryCases = [{ id:"codex/one", agent:"codex" }];',
    );
    const linger = join(dir, "linger.mjs");
    writeFileSync(
      linger,
      `
      import {writeFileSync} from "node:fs";
      writeFileSync(process.argv[2], String(process.pid));
      process.on("SIGINT", () => {});
      process.on("SIGTERM", () => {});
      setInterval(() => {}, 1000);`,
    );
    const waitForSignal = `
      writeFileSync(join(dir,"active"), String(process.pid));
      spawn(process.execPath,[join(dir,"linger.mjs"),join(dir,"detached")],{detached:true,stdio:"ignore"}).unref();
      setInterval(() => {}, 1000);`;
    const common = `
      import {spawn} from "node:child_process";
      import {mkdirSync,writeFileSync} from "node:fs";
      import {dirname,join} from "node:path";
      const dir = ${JSON.stringify(dir)};`;
    writeFileSync(
      join(dir, "npm"),
      `#!/usr/bin/env node
      ${common}
      writeFileSync(join(dir,"root"),dirname(process.cwd()));
      ${
        phase === "install"
          ? waitForSignal
          : `
        const bin = join(process.cwd(),"node_modules",".bin");
        mkdirSync(bin,{recursive:true});
        writeFileSync(join(bin,"codex"),"#!/bin/sh\\necho 'codex-cli 0.1.2'\\n",{mode:0o700});`
      }
    `,
    );
    chmodSync(join(dir, "npm"), 0o700);
    writeFileSync(
      join(helpers, "worker.ts"),
      `
      ${common}
      import {createServer} from "node:net";
      import {once} from "node:events";
      import {tmpdir} from "node:os";
      import {realpathSync} from "node:fs";
      import test from "node:test";
      test("worker", async () => {
        const root = realpathSync(tmpdir());
        if (root !== realpathSync(dirname(dirname(dirname(dirname(process.env.ELWOOD_CANARY_BINARY))))))
          throw Error("worker scratch is outside this run");
        const socketDir = join(root,"elwood-"+"a".repeat(16));
        mkdirSync(socketDir);
        const socket = join(socketDir,"12345678.sock");
        const server = createServer().listen(socket);
        await once(server,"listening");
        writeFileSync(join(dir,"socket"),socket);
        ${waitForSignal}
        await new Promise(()=>{});
      });`,
    );

    const child = spawn(process.execPath, ["scripts/canary/run.mjs"], {
      cwd: dir,
      env: { HOME: dir, PATH: `${dir}:${process.env.PATH}` },
      stdio: "ignore",
    });
    const closed = once(child, "close");
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    });
    await until(() => existsSync(join(dir, "detached")));
    const root = readFileSync(join(dir, "root"), "utf8");
    const pids = ["active", "detached"].map((name) =>
      Number(readFileSync(join(dir, name), "utf8")),
    );
    if (phase === "worker") {
      const socket = readFileSync(join(dir, "socket"), "utf8");
      assert.ok(Buffer.byteLength(socket) < 104);
      assert.ok(existsSync(socket));
    }
    assert.ok(child.kill(signal));
    assert.deepEqual(await closed, [code, null]);
    assert.equal(existsSync(root), false);
    assert.equal(
      processRows().some((row) => pids.includes(row.pid) && !row.stat.startsWith("Z")),
      false,
    );
  });
}

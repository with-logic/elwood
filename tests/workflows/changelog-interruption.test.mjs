/** Exercise failures and overlapping release preparations against disposable inputs. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixture, history, preamble, script } from "./changelog-fixture.mjs";

function runWithPreload(cwd, source) {
  const preload = join(cwd, "interrupt.mjs");
  writeFileSync(preload, source);
  return spawnSync(process.execPath, ["--import", preload, script], { cwd, encoding: "utf8" });
}

test("overlapping preparations preserve a fragment added after the first snapshot", (t) => {
  const { cwd, fragments, changelogPath } = fixture(t, preamble + history);
  writeFileSync(join(fragments, "first.md"), "- First note.\n");

  // The second process uses the real OS lock, with a shorter wait for this held lock.
  writeFileSync(
    join(cwd, "short-wait.mjs"),
    `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
for (const method of ["readFileSync", "readdirSync", "existsSync"]) {
  const original = fs[method];
  fs[method] = (path, ...args) => {
    if (typeof path === "string") {
      const input = relative(process.cwd(), path).split(sep)[0];
      if (["CHANGELOG.md", "package.json", "changelog.d"].includes(input)) {
        fs.writeFileSync("contended-input", input);
      }
    }
    return original(path, ...args);
  };
}
syncBuiltinESMExports();
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  return exec.call(this, /PRAGMA\\s+busy_timeout/i.test(sql) ? "PRAGMA busy_timeout = 0" : sql);
};`,
  );
  // Run the competitor to completion before the first process can publish its receipt.
  const first = runWithPreload(
    cwd,
    `import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (to.endsWith(".tmp-elwood-release-in-progress.json")) {
    fs.writeFileSync("changelog.d/late.md", "- Late note.\\n");
    const second = spawnSync(process.execPath, ["--import", "./short-wait.mjs", process.argv[1]], {
      encoding: "utf8", timeout: 10000,
    });
    if (second.error) throw second.error;
    if (second.status !== 0 && !/database is locked/i.test(second.stderr)) {
      throw new Error("Unexpected competing process failure: " + second.stderr);
    }
  }
  return rename(from, to);
};
syncBuiltinESMExports();`,
  );
  assert.equal(first.status, 0, first.stderr);
  const output = readFileSync(changelogPath, "utf8");
  assert.match(output, /^- First note\.$/mu);
  const late = join(fragments, "late.md");
  const pending = existsSync(late) ? readFileSync(late, "utf8") : "";
  assert.ok(output.includes("- Late note.") || pending === "- Late note.\n", "late note was lost");
  assert.equal(existsSync(join(cwd, "contended-input")), false, "read inputs before locking");
});

test("malformed UTF-8 leaves the changelog and every fragment intact", (t) => {
  const original = preamble + history;
  const { fragments, changelogPath, run } = fixture(t, original);
  const valid = join(fragments, "a-valid.md");
  const invalid = join(fragments, "z-invalid.md");
  const bytes = Buffer.from([0x2d, 0x20, 0xff, 0x0a]);
  writeFileSync(valid, "- Valid note.\n");
  writeFileSync(invalid, bytes);
  const result = run();
  assert.notEqual(result.status, 0);
  assert.equal(readFileSync(changelogPath, "utf8"), original);
  assert.equal(readFileSync(valid, "utf8"), "- Valid note.\n");
  assert.deepEqual(readFileSync(invalid), bytes);
  assert.match(result.stderr, /UTF-8[^\n]*z-invalid\.md/iu);
});

test("a failed changelog directory sync leaves the fragment available for retry", (t) => {
  const { cwd, fragments, changelogPath, run } = fixture(t, preamble + history);
  const note = join(fragments, "pending.md");
  writeFileSync(note, "- Pending note.\n");
  const failDirectorySync = `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const root = fs.statSync(".");
const sync = fs.fsyncSync;
fs.fsyncSync = (fd) => {
  const stat = fs.fstatSync(fd);
  if (stat.dev === root.dev && stat.ino === root.ino) throw new Error("changelog sync failed");
  return sync(fd);
};
syncBuiltinESMExports();`;
  // The second attempt sees the new changelog, but its rename is still unsynced.
  for (let attempt = 0; attempt < 2; attempt++) {
    const interrupted = runWithPreload(cwd, failDirectorySync);
    assert.notEqual(interrupted.status, 0);
    assert.match(interrupted.stderr, /changelog sync failed/u);
    assert.equal(readFileSync(note, "utf8"), "- Pending note.\n");
  }
  const retry = run();
  assert.equal(retry.status, 0, retry.stderr);
  assert.match(readFileSync(changelogPath, "utf8"), /^- Pending note\.$/mu);
  assert.equal(existsSync(note), false);
});

/** Provision the native open-file scanner on Linux CI only when needed (PRD §12). */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");

test("Linux shards install the open-file scanner only when it is unavailable", (t) => {
  const setup =
    /- name: Ensure Linux open-file scanner is available\n {8}if: runner.os == 'Linux'\n {8}shell: bash\n {8}run: \|\n((?: {10}[^\n]*\n)+)/u.exec(
      workflow,
    )?.[1];
  assert.ok(setup);
  const scratch = mkdtempSync(join(tmpdir(), "elwood-open-file-command-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const binary = join(scratch, "lsof");
  const run = () =>
    spawnSync(
      "bash",
      [
        "-e",
        "-c",
        `sudo() { printf '%s\\n' "$*"; }\n${setup.replace("/usr/bin/lsof", '"$SCANNER"')}`,
      ],
      { encoding: "utf8", env: { ...process.env, SCANNER: binary } },
    );
  const missing = run();
  assert.equal(missing.status, 0, missing.stderr);
  assert.equal(missing.stdout, "apt-get update\napt-get install -y --no-install-recommends lsof\n");
  writeFileSync(binary, "", { mode: 0o700 });
  const present = run();
  assert.equal(present.status, 0, present.stderr);
  assert.equal(present.stdout, "");
});

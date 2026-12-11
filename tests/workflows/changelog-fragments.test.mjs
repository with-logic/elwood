/** Exercise release changelog preparation and verification in a disposable repository. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commit, git } from "./git-fixture.mjs";

const script = fileURLToPath(new URL("../../scripts/release-changelog.mjs", import.meta.url));
const preamble = "# Changelog\n\nConsumer-facing changes.\n\n## [Unreleased]\n\n";
const history =
  "## [1.2.2] - 2025-11-07\n\n- Already shipped.\n  Preserve this detail.\n\n## [0.1.1]\n\n- Undated historical release.\n";
const readme = "# Writing release notes\n";

test("the PR gate checks the changelog only when the package version changes", (t) => {
  const { cwd, run } = fixture(t, preamble + history);
  const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  const command =
    /- name: Verify changelog on release PRs\n {8}if: github.event_name == 'pull_request'\n {8}run: \|\n((?: {10}[^\n]*\n)+)/u.exec(
      workflow,
    )?.[1];
  assert.ok(command);
  const verify = () =>
    spawnSync("bash", ["-e", "-o", "pipefail", "-c", command], { cwd, encoding: "utf8" });
  mkdirSync(join(cwd, "scripts"));
  copyFileSync(script, join(cwd, "scripts", "release-changelog.mjs"));
  git(cwd, "add", ".");
  commit(cwd, "base");
  commit(cwd, "ordinary PR");
  assert.equal(verify().status, 0);
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ version: "1.3.0" }));
  git(cwd, "add", "package.json");
  commit(cwd, "version bump");
  assert.match(verify().stderr, /commit the assembled notes/u);
  assert.equal(run().status, 0);
  assert.equal(verify().status, 0);
});

function fixture(t, changelog) {
  const cwd = mkdtempSync(join(tmpdir(), "elwood-changelog-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  git(cwd, "init", "-q");
  const fragments = join(cwd, "changelog.d");
  const log = join(cwd, "CHANGELOG.md");
  mkdirSync(fragments);
  writeFileSync(join(fragments, "README.md"), readme);
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ version: "1.2.3" }));
  writeFileSync(log, changelog);
  return {
    cwd,
    fragments,
    log,
    run: (...args) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" }),
  };
}

test("preparation moves legacy notes and sorted fragments into the package version once", (t) => {
  const legacy = "- Legacy note.\n  Keep the continuation.";
  const { fragments, log, run } = fixture(t, `${preamble}${legacy}\n\n${history}`);
  writeFileSync(join(fragments, "zebra.md"), "- Last by filename.\n");
  writeFileSync(join(fragments, "apple.md"), "- First by filename.\n");
  const prepared = run();
  assert.equal(prepared.status, 0, prepared.stderr);
  const output = readFileSync(log, "utf8");
  assert.ok(output.startsWith(preamble));
  assert.ok(output.endsWith(history));
  const release = output.slice(preamble.length, -history.length).trimEnd();
  const [heading, ...body] = release.split("\n");
  assert.match(heading, /^## \[1\.2\.3\] - \d{4}-\d{2}-\d{2}$/u);
  assert.deepEqual(body.filter(Boolean), [
    ...legacy.split("\n"),
    "- First by filename.",
    "- Last by filename.",
  ]);
  assert.deepEqual(readdirSync(fragments), ["README.md"]);
  assert.equal(readFileSync(join(fragments, "README.md"), "utf8"), readme);
  const rerun = run();
  assert.equal(rerun.status, 0, rerun.stderr);
  assert.equal(readFileSync(log, "utf8"), output);
});

test("an invalid fragment leaves the changelog and all fragments intact", (t) => {
  const original = preamble + history;
  const { fragments, log, run } = fixture(t, original);
  const valid = join(fragments, "a-valid.md");
  const invalid = join(fragments, "z-invalid.md");
  writeFileSync(valid, "- Valid note.\n");
  writeFileSync(invalid, "- First.\n - Second.\n");
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /one Markdown bullet/u);
  assert.equal(readFileSync(log, "utf8"), original);
  assert.equal(readFileSync(valid, "utf8"), "- Valid note.\n");
  assert.equal(readFileSync(invalid, "utf8"), "- First.\n - Second.\n");
});

test("retry finishes interrupted cleanup without consuming a newly added note", (t) => {
  const { cwd, fragments, log, run } = fixture(t, preamble + history);
  const pending = join(fragments, "one.md");
  writeFileSync(pending, "- A note.\n");
  const fault = join(cwd, "interrupt.mjs");
  writeFileSync(
    fault,
    `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const remove = fs.rmSync;
fs.rmSync = (path, options) => {
  if (path === "changelog.d/one.md") throw new Error("interrupted cleanup");
  return remove(path, options);
};
syncBuiltinESMExports();`,
  );
  const interrupted = spawnSync(process.execPath, ["--import", fault, script], {
    cwd,
    encoding: "utf8",
  });
  assert.match(interrupted.stderr, /interrupted cleanup/u);
  assert.notEqual(run("--check").status, 0);
  const assembled = readFileSync(log, "utf8");
  writeFileSync(join(fragments, "new.md"), "- A note.\n");
  assert.notEqual(run().status, 0);
  assert.deepEqual(readdirSync(fragments).sort(), ["README.md", "new.md"]);
  assert.equal(readFileSync(log, "utf8"), assembled);
});

test("the documented npm version hook assembles notes without tagging the fixture", (t) => {
  const { cwd, fragments, log } = fixture(t, preamble + history);
  const { scripts } = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  );
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({
      name: "release-fixture",
      version: "1.2.2",
      private: true,
      scripts: { version: scripts.version, "changelog:release": scripts["changelog:release"] },
    }),
  );
  mkdirSync(join(cwd, "scripts"));
  copyFileSync(script, join(cwd, "scripts", "release-changelog.mjs"));
  writeFileSync(join(fragments, "feature.md"), "- Fixture feature.\n");
  const result = spawnSync(
    "npm",
    ["--offline", "--no-git-tag-version", "--ignore-scripts=false", "version", "1.2.3"],
    { cwd, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(log, "utf8"), /## \[1\.2\.3\] - [\d-]+\n\n- Fixture feature\./u);
  assert.deepEqual(readdirSync(fragments), ["README.md"]);
  assert.equal(git(cwd, "tag", "--list"), "");
});

test("--check requires the prepared heading and no pending fragments without editing files", (t) => {
  const original = preamble + history;
  const { fragments, log, run } = fixture(t, original);
  assert.notEqual(run("--check").status, 0);
  assert.equal(readFileSync(log, "utf8"), original);
  const prepared = `${preamble}## [1.2.3] - 2025-12-01\n\n- New note.\n\n${history}`;
  writeFileSync(log, prepared);
  const checked = run("--check");
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(readFileSync(log, "utf8"), prepared);
  const pending = join(fragments, "pending.md");
  writeFileSync(pending, "- Still pending.\n");
  assert.notEqual(run("--check").status, 0);
  assert.equal(readFileSync(log, "utf8"), prepared);
  assert.equal(readFileSync(pending, "utf8"), "- Still pending.\n");
});

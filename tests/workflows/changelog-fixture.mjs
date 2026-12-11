/** Creates a disposable repository with changelog release inputs. */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "./git-fixture.mjs";

export const script = fileURLToPath(
  new URL("../../scripts/release-changelog.mjs", import.meta.url),
);
export const preamble = "# Changelog\n\nConsumer-facing changes.\n\n## [Unreleased]\n\n";
export const history =
  "## [1.2.2] - 2025-11-07\n\n- Already shipped.\n  Preserve this detail.\n\n## [0.1.1]\n\n- Undated historical release.\n";
export const readme = "# Writing release notes\n";

export function fixture(t, changelog) {
  const cwd = mkdtempSync(join(tmpdir(), "elwood-changelog-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  git(cwd, "init", "-q");
  const fragments = join(cwd, "changelog.d");
  const changelogPath = join(cwd, "CHANGELOG.md");
  mkdirSync(fragments);
  writeFileSync(join(fragments, "README.md"), readme);
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ version: "1.2.3" }));
  writeFileSync(changelogPath, changelog);
  return {
    cwd,
    fragments,
    changelogPath,
    run: (...args) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" }),
  };
}

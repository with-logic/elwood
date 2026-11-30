/**
 * Unit tests for the Codex config compare-and-swap restore.
 * Covers PRD §5.3 and C-CODEX-14.
 */

import {
  chmodSync,
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  restoreCodexConfig,
  restoreFailureRaw,
  snapshotCodexConfig,
} from "../../src/codex/config/restore.ts";
import { elwoodError } from "../../src/core/errors.ts";
import { tripleQuotedModels, valueTextAhead } from "./codex-config-strings.ts";
import { restoreCodexHome, tempCodexHome } from "./helpers.ts";

afterEach(restoreCodexHome);

const baseConfig = 'model = "gpt-5.5"\nmodel_reasoning_effort = "high"\nfoo = 1\n\n[hooks]\n';

describe("codex config restore", () => {
  test("C-CODEX-14 restores when only root model keys changed", () => {
    const path = tempCodexHome(baseConfig);
    const snapshot = snapshotCodexConfig(path);
    writeFileSync(
      path,
      'model = "gpt-5.4"\nmodel_reasoning_effort = "medium"\nfoo = 1\n\n[hooks]\n',
    );
    expect(restoreCodexConfig({ path, snapshot })).toBe("restored");
    expect(readFileSync(path, "utf8")).toBe(baseConfig);
  });

  test("C-CODEX-14 reports unchanged when the picker wrote nothing", () => {
    const path = tempCodexHome(baseConfig);
    expect(restoreCodexConfig({ path, snapshot: snapshotCodexConfig(path) })).toBe("unchanged");
    expect(readFileSync(path, "utf8")).toBe(baseConfig);
  });

  test("C-CODEX-14 skips instead of clobbering concurrent edits", () => {
    const path = tempCodexHome(baseConfig);
    const snapshot = snapshotCodexConfig(path);
    const concurrent = 'model = "gpt-5.4"\nfoo = 2\n\n[hooks]\n';
    writeFileSync(path, concurrent);
    expect(restoreCodexConfig({ path, snapshot })).toBe("skipped");
    expect(readFileSync(path, "utf8")).toBe(concurrent);
  });

  test("C-CODEX-14 model keys inside tables are protected, not stripped", () => {
    const path = tempCodexHome('model = "gpt-5.5"\n\n[profiles.fast]\nmodel = "gpt-5.4-mini"\n');
    const snapshot = snapshotCodexConfig(path);
    writeFileSync(path, 'model = "gpt-5.4"\n\n[profiles.fast]\nmodel = "changed"\n');
    expect(restoreCodexConfig({ path, snapshot })).toBe("skipped");
  });

  test.each(valueTextAhead)("C-CODEX-14 restores a root model after %s", (_name, ahead) => {
    const config = (model: string) =>
      [...ahead, `model = "${model}"`, "", "[hooks]", ""].join("\n");
    const path = tempCodexHome(config("gpt-6.1-sol"));
    const snapshot = snapshotCodexConfig(path);
    writeFileSync(path, config("gpt-5.4"));
    expect(restoreCodexConfig({ path, snapshot })).toBe("restored");
    expect(readFileSync(path, "utf8")).toBe(config("gpt-6.1-sol"));
  });

  test.each(tripleQuotedModels)("C-CODEX-14 restores a root model set to %s", (_name, model) => {
    const before = `${model}\nfoo = 1\n\n[hooks]\n`;
    const path = tempCodexHome(before);
    const snapshot = snapshotCodexConfig(path);
    writeFileSync(path, 'model = "gpt-5.4"\nfoo = 1\n\n[hooks]\n');
    expect(restoreCodexConfig({ path, snapshot })).toBe("restored");
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  test("C-CODEX-14 an edit to model text inside a multiline string is a concurrent edit", () => {
    const config = (quoted: string, model: string) =>
      `developer_instructions = '''\nmodel = "${quoted}"\n'''\nmodel = "${model}"\n`;
    const path = tempCodexHome(config("gpt-6.1-sol", "gpt-6.1-sol"));
    const snapshot = snapshotCodexConfig(path);
    writeFileSync(path, config("gpt-6-luna", "gpt-5.4"));
    expect(restoreCodexConfig({ path, snapshot })).toBe("skipped");
    expect(readFileSync(path, "utf8")).toBe(config("gpt-6-luna", "gpt-5.4"));
  });

  test.each([
    ["a comment after the closing delimiter", 'model = """\ngpt-5.4""" # keep this note\n'],
    ["a comment on a single-line model", 'model = "gpt-5.4" # keep this note\n'],
    ["an unterminated value being edited", 'model = """\ngpt-5.4\nextra = 2\n'],
    ["an invalid suffix being edited", 'model = """gpt-5.4""" extra\n'],
    ["a malformed escape under a quoted model key", String.raw`"m\u006fdel" = "editing\q"`],
  ])("C-CODEX-14 preserves %s during a restore", (_name, model) => {
    const before = 'foo = 1\nmodel = "gpt-6.1-sol"';
    const path = tempCodexHome(before);
    const snapshot = snapshotCodexConfig(path);
    const concurrent = `foo = 1\n${model.trimEnd()}`;
    writeFileSync(path, concurrent);
    expect(restoreCodexConfig({ path, snapshot })).toBe("skipped");
    expect(readFileSync(path, "utf8")).toBe(concurrent);
  });

  test("C-CODEX-14 an unchanged comment beside the model still permits the restore", () => {
    const before = 'model = """\ngpt-6.1-sol""" # pinned\nfoo = 1\n';
    const path = tempCodexHome(before);
    const snapshot = snapshotCodexConfig(path);
    writeFileSync(path, 'model = "gpt-5.4" # pinned\nfoo = 1\n');
    expect(restoreCodexConfig({ path, snapshot })).toBe("restored");
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  test("C-CODEX-14 skips restore when the user edits an existing model comment", () => {
    const path = tempCodexHome('model = """\ngpt-6.1-sol""" # pinned\nfoo = 1\n');
    const snapshot = snapshotCodexConfig(path);
    const concurrent = 'model = "gpt-5.4" # revised\nfoo = 1\n';
    writeFileSync(path, concurrent);
    expect(restoreCodexConfig({ path, snapshot })).toBe("skipped");
    expect(readFileSync(path, "utf8")).toBe(concurrent);
  });

  test("C-CODEX-14 a file that vanished during the switch is skipped, never recreated", () => {
    const path = tempCodexHome();
    const home = dirname(path);
    expect(snapshotCodexConfig(path)).toBeUndefined();
    expect(restoreCodexConfig({ path, snapshot: baseConfig })).toBe("skipped");
    expect(readdirSync(home)).toEqual([]);
  });

  test("C-CODEX-14 with no snapshot, a config.toml the picker created is `no_snapshot`", () => {
    // No config existed before the switch: the created file is left in place and the
    // outcome names the real situation, not a concurrent edit.
    const path = tempCodexHome('model = "gpt-5.4"\n');
    expect(restoreCodexConfig({ path, snapshot: undefined })).toBe("no_snapshot");
    expect(readFileSync(path, "utf8")).toBe('model = "gpt-5.4"\n');
  });

  test("C-CODEX-14 with no snapshot and still no file there is nothing to report", () => {
    const path = tempCodexHome();
    expect(restoreCodexConfig({ path, snapshot: undefined })).toBe("unchanged");
  });

  test("C-CODEX-14 the restore is atomic: no temp file is left behind and the mode survives", () => {
    const path = tempCodexHome(baseConfig);
    chmodSync(path, 0o640);
    const snapshot = snapshotCodexConfig(path);
    writeFileSync(
      path,
      'model = "gpt-5.4"\nmodel_reasoning_effort = "medium"\nfoo = 1\n\n[hooks]\n',
    );
    expect(restoreCodexConfig({ path, snapshot })).toBe("restored");
    expect(readFileSync(path, "utf8")).toBe(baseConfig);
    expect(statSync(path).mode & 0o777).toBe(0o640);
    expect(readdirSync(dirname(path))).toEqual(["config.toml"]); // the temp file was renamed away
  });

  test("C-CODEX-14 a symlinked config.toml is written THROUGH to its target", () => {
    // Renaming onto the link path would replace the user's symlink with a regular
    // file; the restore must land in the resolved target and leave the link intact.
    const path = tempCodexHome();
    const home = dirname(path);
    const target = join(home, "real-config.toml");
    writeFileSync(target, baseConfig);
    symlinkSync(target, join(home, "config.toml"));
    const snapshot = snapshotCodexConfig(path);
    writeFileSync(
      target,
      'model = "gpt-5.4"\nmodel_reasoning_effort = "medium"\nfoo = 1\n\n[hooks]\n',
    );
    expect(restoreCodexConfig({ path, snapshot })).toBe("restored");
    expect(lstatSync(join(home, "config.toml")).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe(baseConfig);
    expect(readdirSync(home).sort()).toEqual(["config.toml", "real-config.toml"]);
  });

  test("C-CODEX-14 restoreFailureRaw is content-free: path + bounded errno code only", () => {
    // An errno error contributes its string code; anything else (a message-only
    // Error, a non-Error) normalizes to UNKNOWN so no raw message text is persisted.
    expect(restoreFailureRaw("/c.toml", Object.assign(new Error("x"), { code: "EACCES" }))).toBe(
      "/c.toml (EACCES)",
    );
    expect(restoreFailureRaw("/c.toml", new Error("secret leaked here"))).toBe("/c.toml (UNKNOWN)");
    expect(restoreFailureRaw("/c.toml", "boom")).toBe("/c.toml (UNKNOWN)");
    // A config read that failed is typed, and keeps its errno as `details.code` (C-CODEX-25).
    const unread = elwoodError("model_automation_failed", "x", { path: "/c.toml", code: "EFTYPE" });
    expect(restoreFailureRaw("/c.toml", unread)).toBe("/c.toml (EFTYPE)");
    expect(restoreFailureRaw("/c.toml", elwoodError("model_automation_failed", "x"))).toBe(
      "/c.toml (UNKNOWN)",
    );
  });
});

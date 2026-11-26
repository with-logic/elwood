/**
 * The effort a fresh Codex launch's config files set, read as Codex 0.172 reads them: the
 * `--profile` file's root `model_reasoning_effort`, else config.toml's (PRD §5.3, C-API-28).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { configuredCodexEffort } from "../../src/codex/config/effort.ts";
import { restoreCodexHome, tempCodexHome } from "./helpers.ts";

afterEach(restoreCodexHome);

/** A temporary `CODEX_HOME` holding `files`, named relative to it. */
function codexHome(files: Readonly<Record<string, string>>): string {
  const home = dirname(tempCodexHome());
  for (const [name, text] of Object.entries(files)) writeFileSync(join(home, name), text);
  return home;
}

test.each([
  ["a root key", 'model_reasoning_effort = "low"\n', { file: "config", text: "low" }],
  [
    "a triple-quoted root key",
    "model_reasoning_effort = '''high'''\n",
    { file: "config", text: "high" },
  ],
  ["no key", 'model = "gpt-6-luna"\n', undefined],
  // Codex 0.172 refuses the legacy table, and so never reads its key.
  ["only a profile table's key", '[profiles.deep]\nmodel_reasoning_effort = "low"\n', undefined],
])("C-API-28 config.toml with %s", (_name, config, expected) => {
  expect(configuredCodexEffort(codexHome({ "config.toml": config }), undefined)).toEqual(expected);
});

test("C-API-28 the --profile file's root key wins over config.toml's", () => {
  const home = codexHome({
    "config.toml": 'model_reasoning_effort = "low"\n',
    "deep.config.toml": 'model_reasoning_effort = "none"\n',
  });
  expect(configuredCodexEffort(home, "deep")).toEqual({ file: "profile", text: "none" });
  expect(configuredCodexEffort(home, "fast")).toEqual({ file: "config", text: "low" });
});

const profileFiles = {
  "config.toml": 'model_reasoning_effort = "low"\n',
  "deep.config.toml": 'model_reasoning_effort = "high"\n',
};

test("C-API-28 an empty --profile reads config.toml alone, as no --profile is sent", () => {
  expect(configuredCodexEffort(codexHome(profileFiles), "")).toEqual({
    file: "config",
    text: "low",
  });
});

// Codex refuses each of these names, so nothing it would read applies.
test.each(["..", ".", "../deep", "a/b"])("C-API-28 --profile %j maps to no file", (profile) => {
  expect(configuredCodexEffort(codexHome(profileFiles), profile)).toBeUndefined();
});

test("C-API-28 a config file that cannot be read sets nothing", () => {
  const home = codexHome({});
  mkdirSync(join(home, "config.toml")); // EISDIR
  expect(configuredCodexEffort(home, undefined)).toBeUndefined();
});

test("C-API-28 a --profile file that cannot be read sets nothing, not config.toml's effort", () => {
  const home = codexHome({ "config.toml": 'model_reasoning_effort = "low"\n' });
  mkdirSync(join(home, "deep.config.toml")); // EISDIR
  expect(configuredCodexEffort(home, "deep")).toBeUndefined();
});

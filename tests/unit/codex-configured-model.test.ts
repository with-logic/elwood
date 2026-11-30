/**
 * Unit tests for reading the Codex configured default model from a real config.toml.
 * Covers PRD §5.3 `isDefault` and C-API-23.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { configuredCodexModel } from "../../src/codex/config/default-model.ts";
import { tripleQuotedModels, valueTextAhead } from "./codex-config-strings.ts";
import { restoreCodexHome, tempCodexHome } from "./helpers.ts";

afterEach(restoreCodexHome);

describe("Codex configured default model", () => {
  test("C-API-23 reads the root model key", () => {
    const path = tempCodexHome(
      'model = "gpt-6.1-sol" # pinned\nmodel_reasoning_effort = "high"\n\n[hooks]\n',
    );
    expect(configuredCodexModel(path)).toBe("gpt-6.1-sol");
  });

  test("C-API-23 reads a single-quoted root model", () => {
    const path = tempCodexHome("model = 'gpt-6-luna'\n");
    expect(configuredCodexModel(path)).toBe("gpt-6-luna");
  });

  test.each([
    [String.raw`model = "gpt\u002D6-luna"`, "gpt-6-luna"],
    [String.raw`"m\u006fdel" = "gpt-6-luna"`, "gpt-6-luna"],
    [String.raw`model = "gpt-6-\U0000006Cuna"`, "gpt-6-luna"],
    [String.raw`model = "model-\U0001F680"`, "model-🚀"],
    [String.raw`model = "say \"hi\"\b\t\n\f\r\\"`, 'say "hi"\b\t\n\f\r\\'],
    [String.raw`model = 'gpt\u002D6-luna'`, String.raw`gpt\u002D6-luna`],
    [String.raw`model = "invalid\U00110000\uD800"`, undefined],
  ])("C-API-23 reads the TOML value of %s", (assignment, expected) => {
    expect(configuredCodexModel(tempCodexHome(assignment))).toBe(expected);
  });

  test("C-API-23 ignores a model key that belongs to a table", () => {
    const path = tempCodexHome(
      'model_reasoning_effort = "medium"\n\n[profiles.fast]\nmodel = "gpt-6-luna"\n',
    );
    expect(configuredCodexModel(path)).toBeUndefined();
  });

  test("C-API-23 has no configured model without a config file", () => {
    const path = tempCodexHome();
    expect(configuredCodexModel(path)).toBeUndefined();
  });

  test("C-API-23 a config that exists but cannot be read is an error, never 'no default'", () => {
    const path = tempCodexHome();
    mkdirSync(path); // config.toml is a directory: EISDIR
    expect(() => configuredCodexModel(path)).toThrow(
      expect.objectContaining({
        code: "model_automation_failed",
        details: { path, code: "EISDIR" },
      }),
    );
  });

  test.each([
    ["bare", "[profiles.fast]"],
    ["double-quoted", '[profiles."fast"]'],
    ["escape in a quoted name", String.raw`[profiles."f\u0061st"]`],
    ["single-quoted", "[ profiles.'fast' ]"],
  ])("C-API-23 prefers the model of the root-selected %s profile", (_name, header) => {
    const path = tempCodexHome(
      [
        'model = "gpt-6.1-sol"',
        'profile = "fast"',
        "",
        "[profiles.deep]",
        'model = "gpt-6-astra"',
        "",
        header,
        'model = "gpt-6-luna"',
        "",
        "[profiles.fast.extra]",
        'model = "gpt-5.6-sol"',
      ].join("\n"),
    );
    expect(configuredCodexModel(path)).toBe("gpt-6-luna");
  });

  test("C-API-23 prefers the model of a single-quoted root-selected profile", () => {
    const path = tempCodexHome(
      `model = "gpt-6.1-sol"\nprofile = 'fast'\n\n[profiles.fast]\nmodel = "gpt-6-luna"\n`,
    );
    expect(configuredCodexModel(path)).toBe("gpt-6-luna");
  });

  test.each(
    valueTextAhead,
  )("C-API-23 never reads a key or header from inside %s", (_name, before) => {
    const path = tempCodexHome([...before, 'model = "gpt-6.1-sol"', "", "[hooks]"].join("\n"));
    expect(configuredCodexModel(path)).toBe("gpt-6.1-sol");
  });

  test.each(tripleQuotedModels)("C-API-23 reads a root model set to %s", (_name, model) => {
    const path = tempCodexHome(`${model}\nmodel_reasoning_effort = "high"\n\n[hooks]\n`);
    expect(configuredCodexModel(path)).toBe("gpt-6.1-sol");
  });

  test.each(
    tripleQuotedModels,
  )("C-API-23 a selected profile's model set to %s wins", (_name, model) => {
    const path = tempCodexHome(
      `model = "gpt-6-astra"\nprofile = "fast"\n\n[profiles.fast]\n${model}\n\n[hooks]\n`,
    );
    expect(configuredCodexModel(path)).toBe("gpt-6.1-sol");
  });

  test("C-API-23 never selects a profile by a header inside a multiline string", () => {
    const path = tempCodexHome(
      `profile = "fast"\nnotes = '''\n[profiles.fast]\nmodel = "gpt-wrong"\n'''\nmodel = "gpt-6.1-sol"\n`,
    );
    expect(configuredCodexModel(path)).toBe("gpt-6.1-sol");
  });

  test.each([
    ["a number", "model = 5"],
    ["a multiline string that never closes", 'model = """gpt-6.1-sol'],
    ["a basic string left open on its line", 'model = "gpt-6.1-sol\nnotes = "x"'],
  ])("C-API-23 a root model set to %s names no model", (_name, model) => {
    expect(configuredCodexModel(tempCodexHome(`${model}\n`))).toBeUndefined();
  });

  test("C-API-23 a string value can follow non-string model assignments during an edit", () => {
    const path = tempCodexHome(`${"model = 5\n".repeat(300)}model = "gpt-6.1-sol"\n`);
    expect(configuredCodexModel(path)).toBe("gpt-6.1-sol");
  });

  test.each([
    ['model = """gpt-6.1-sol""""', 'gpt-6.1-sol"'],
    ["model = '''gpt-6.1-sol'''''", "gpt-6.1-sol''"],
  ])("C-API-23 retains quotes at the end of %s", (model, expected) => {
    expect(configuredCodexModel(tempCodexHome(model))).toBe(expected);
  });

  test("C-API-23 an escaped backslash does not join a following line", () => {
    const value = ["gpt-6.1-\\\\", "sol"].join("\n");
    const path = tempCodexHome(`model = """${value}"""`);
    expect(configuredCodexModel(path)).toBe("gpt-6.1-\\\nsol");
  });

  test("C-API-23 falls back to the root model when the selected profile sets none", () => {
    const path = tempCodexHome(
      'model = "gpt-6.1-sol"\nprofile = "fast"\n\n[profiles.fast]\nmodel_reasoning_effort = "low"\n[profiles.deep]\nmodel = "gpt-6-astra"\n',
    );
    expect(configuredCodexModel(path)).toBe("gpt-6.1-sol");
  });

  test("C-API-23 a multiline model in the selected profile takes precedence over the root model", () => {
    const path = tempCodexHome(
      'model = "gpt-6.1-sol"\nprofile = "fast"\n\n[profiles.fast]\nmodel = """\ngpt-6-luna"""\n',
    );
    expect(configuredCodexModel(path)).toBe("gpt-6-luna");
  });

  test("C-API-23 a selected file profile needs a root model to override config.toml", () => {
    const path = tempCodexHome('model = "gpt-6.1-sol"\n');
    writeFileSync(
      join(dirname(path), "fast.config.toml"),
      '[profiles.fast]\nmodel = "gpt-6-luna"\n',
    );
    expect(configuredCodexModel(path, "fast")).toBe("gpt-6.1-sol");
    expect(configuredCodexModel(path, "../fast")).toBeUndefined();
  });

  test("C-API-23 an unreadable selected profile identifies the profile file", () => {
    const path = tempCodexHome('model = "gpt-6.1-sol"\n');
    const profilePath = join(dirname(path), "fast.config.toml");
    mkdirSync(profilePath);
    expect(() => configuredCodexModel(path, "fast")).toThrow(
      expect.objectContaining({
        code: "model_automation_failed",
        details: { path: profilePath, code: "EISDIR" },
      }),
    );
  });

  test("C-API-23 falls back to the root model when the selected profile is missing", () => {
    const path = tempCodexHome('profile = "gone"\nmodel = "gpt-6.1-sol"\n');
    expect(configuredCodexModel(path)).toBe("gpt-6.1-sol");
  });
});

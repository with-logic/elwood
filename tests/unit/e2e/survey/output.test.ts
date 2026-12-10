/**
 * Where the signal survey writes (C-E2E-56, PRD §12): raw recordings and screens owner-only and
 * never inside the repository, and a fixture only when it passes the content check.
 */

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SurveyEntry } from "../../../e2e/survey/entry.ts";
import { saveScreen, writeRawSurvey, writeSurvey } from "../../../e2e/survey/output.ts";

const target = { agent: "codex", version: "0.1.0", fileStem: "plain" } as const;
const entries: SurveyEntry[] = [{ atMs: 0, source: "status", name: "ready" }];

describe("C-E2E-56 survey output", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  test("writes a raw recording owner-only", () => {
    const root = mkdtempSync(join(tmpdir(), "elwood-raw-"));
    dirs.push(root);
    vi.stubEnv("ELWOOD_SURVEY_RAW_DIR", root);
    writeRawSurvey(target, entries);
    expect(statSync(join(root, "codex-0.1.0")).mode & 0o777).toBe(0o700);
    expect(statSync(join(root, "codex-0.1.0", "plain.jsonl")).mode & 0o777).toBe(0o600);
  });

  test("refuses a raw root inside the repository", () => {
    const inside = resolve(import.meta.dirname, "raw-inside-repo");
    dirs.push(inside);
    vi.stubEnv("ELWOOD_SURVEY_RAW_DIR", inside);
    expect(() => writeRawSurvey(target, entries)).toThrow(/outside the repository/);
    expect(existsSync(inside)).toBe(false);
  });

  test("refuses a root outside the repository that links into it, creating nothing there", () => {
    const root = mkdtempSync(join(tmpdir(), "elwood-raw-"));
    dirs.push(root);
    const link = join(root, "link");
    symlinkSync(resolve(import.meta.dirname), link);
    vi.stubEnv("ELWOOD_SURVEY_RAW_DIR", join(link, "raw-inside-repo"));
    dirs.push(resolve(import.meta.dirname, "raw-inside-repo"));
    expect(() => writeRawSurvey(target, entries)).toThrow(/outside the repository/);
    expect(existsSync(resolve(import.meta.dirname, "raw-inside-repo"))).toBe(false);
  });

  test("refuses a version or a name that is not one plain path component", () => {
    const root = mkdtempSync(join(tmpdir(), "elwood-raw-"));
    dirs.push(root);
    vi.stubEnv("ELWOOD_SURVEY_RAW_DIR", root);
    expect(() => writeRawSurvey({ ...target, version: "../x" }, entries)).toThrow(/target/);
    expect(() => writeRawSurvey({ ...target, fileStem: "a/b" }, entries)).toThrow(/file name/);
    const screen = { terminal: { snapshot: () => ({ text: "screen" }) } };
    vi.stubEnv("ELWOOD_SURVEY_SCREENS_DIR", root);
    expect(() => saveScreen(screen, target, "../up")).toThrow(/file name/);
    vi.stubEnv("ELWOOD_SURVEY_FIXTURES_DIR", root);
    expect(() => writeSurvey({ ...target, version: "../x" }, entries)).toThrow(/target/);
    expect(() => writeSurvey({ ...target, fileStem: "a/b" }, entries)).toThrow(/file name/);
  });

  test("refuses a target directory that is a symlink, and never writes through a linked file", () => {
    const root = mkdtempSync(join(tmpdir(), "elwood-raw-"));
    const elsewhere = mkdtempSync(join(tmpdir(), "elwood-elsewhere-"));
    dirs.push(root, elsewhere);
    vi.stubEnv("ELWOOD_SURVEY_RAW_DIR", root);
    symlinkSync(elsewhere, join(root, "codex-0.1.0"));
    expect(() => writeRawSurvey(target, entries)).toThrow(/not a directory this user owns/);
    rmSync(join(root, "codex-0.1.0"));
    mkdirSync(join(root, "codex-0.1.0"));
    const victim = join(elsewhere, "victim.txt");
    writeFileSync(victim, "keep");
    symlinkSync(victim, join(root, "codex-0.1.0", "plain.jsonl"));
    expect(() => writeRawSurvey(target, entries)).toThrow();
    expect(readFileSync(victim, "utf8")).toBe("keep");
  });

  test("makes an existing target directory and file owner-only before writing", () => {
    const root = mkdtempSync(join(tmpdir(), "elwood-raw-"));
    dirs.push(root);
    vi.stubEnv("ELWOOD_SURVEY_RAW_DIR", root);
    mkdirSync(join(root, "codex-0.1.0"), { mode: 0o755 });
    writeFileSync(join(root, "codex-0.1.0", "plain.jsonl"), "old content that is longer", {
      mode: 0o644,
    });
    chmodSync(join(root, "codex-0.1.0"), 0o755);
    writeRawSurvey(target, entries);
    expect(statSync(join(root, "codex-0.1.0")).mode & 0o777).toBe(0o700);
    const file = join(root, "codex-0.1.0", "plain.jsonl");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toBe(`${JSON.stringify(entries[0])}\n`);
  });

  test("writes a fixture only when it holds no content", () => {
    const root = mkdtempSync(join(tmpdir(), "elwood-fixtures-"));
    dirs.push(root);
    vi.stubEnv("ELWOOD_SURVEY_FIXTURES_DIR", root);
    const leaky: SurveyEntry[] = [{ atMs: 0, source: "hook", name: "Stop", detail: { x: "hi" } }];
    writeSurvey({ ...target, fileStem: "leaky" }, leaky);
    writeSurvey(target, entries);
    expect(existsSync(join(root, "codex-0.1.0", "signals", "leaky.jsonl"))).toBe(false);
    expect(existsSync(join(root, "codex-0.1.0", "signals", "plain.jsonl"))).toBe(true);
  });
});

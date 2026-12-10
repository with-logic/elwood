/**
 * Where the signal survey writes (C-E2E-56, PRD §12): raw recordings and screens owner-only and
 * never inside the repository, and a fixture only when it passes the content check.
 */

import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { writeRawSurvey, writeSurvey } from "../../../e2e/survey/output.ts";
import type { SurveyEntry } from "../../../e2e/survey/recorder.ts";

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

/**
 * How the signal survey writes its files (C-E2E-56, PRD §12): never into a FIFO or through a hard
 * link, never under a folder another user can change, and a fixture never through a symlinked
 * folder or file.
 */

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SurveyEntry } from "../../../e2e/survey/entry.ts";
import { writeRawSurvey, writeSurvey } from "../../../e2e/survey/output.ts";

const target = { agent: "codex", version: "0.1.0", fileStem: "plain" } as const;
const entries: SurveyEntry[] = [{ atMs: 0, source: "status", name: "ready" }];

describe("C-E2E-56 survey private files", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) {
      chmodSync(dir, 0o700);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const scratch = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  };

  test("refuses a FIFO at the target without waiting for a reader", () => {
    const root = scratch("elwood-raw-");
    vi.stubEnv("ELWOOD_SURVEY_RAW_DIR", root);
    mkdirSync(join(root, "codex-0.1.0"), { mode: 0o700 });
    execFileSync("mkfifo", [join(root, "codex-0.1.0", "plain.jsonl")]);
    expect(() => writeRawSurvey(target, entries)).toThrow();
  });

  test("refuses a target hard-linked to another file, leaving that file as it was", () => {
    const root = scratch("elwood-raw-");
    const elsewhere = scratch("elwood-elsewhere-");
    vi.stubEnv("ELWOOD_SURVEY_RAW_DIR", root);
    mkdirSync(join(root, "codex-0.1.0"), { mode: 0o700 });
    const victim = join(elsewhere, "victim.txt");
    writeFileSync(victim, "keep");
    linkSync(victim, join(root, "codex-0.1.0", "plain.jsonl"));
    expect(() => writeRawSurvey(target, entries)).toThrow(/singly linked/);
    expect(readFileSync(victim, "utf8")).toBe("keep");
  });

  test("refuses a root under a folder others can write to that is not sticky", () => {
    const open = scratch("elwood-open-");
    chmodSync(open, 0o777);
    vi.stubEnv("ELWOOD_SURVEY_RAW_DIR", join(open, "raw"));
    expect(() => writeRawSurvey(target, entries)).toThrow(/another user can change/);
  });

  test("never writes a fixture through a symlinked folder or file", () => {
    const root = scratch("elwood-fixtures-");
    const elsewhere = scratch("elwood-elsewhere-");
    vi.stubEnv("ELWOOD_SURVEY_FIXTURES_DIR", root);
    symlinkSync(elsewhere, join(root, "codex-0.1.0"));
    expect(() => writeSurvey(target, entries)).toThrow(/not a directory this user owns/);
    rmSync(join(root, "codex-0.1.0"));
    mkdirSync(join(root, "codex-0.1.0"));
    symlinkSync(elsewhere, join(root, "codex-0.1.0", "signals"));
    expect(() => writeSurvey(target, entries)).toThrow(/not a directory this user owns/);
    rmSync(join(root, "codex-0.1.0", "signals"));
    mkdirSync(join(root, "codex-0.1.0", "signals"));
    const victim = join(elsewhere, "victim.txt");
    writeFileSync(victim, "keep");
    symlinkSync(victim, join(root, "codex-0.1.0", "signals", "plain.jsonl"));
    expect(() => writeSurvey(target, entries)).toThrow();
    expect(readFileSync(victim, "utf8")).toBe("keep");
  });
});

/**
 * When the random source cannot generate a launch's handoff nonce, the launch fails with the
 * typed `pty_start_failed` error and its cause before it spawns a PTY, on either adapter (PRD
 * §9, C-ERR-05, C-PTY-10).
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";

const entropy = vi.hoisted(() => ({ fails: false }));

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    randomBytes: (size: number) => {
      if (entropy.fails) throw new Error("entropy unavailable");
      return actual.randomBytes(size);
    },
  };
});

const { startClaude, startCodex } = await import("../../src/index.ts");

afterEach(async () => {
  entropy.fails = false;
  await claude.resetFakes();
  await codex.resetFakes();
});

describe("C-ERR-05 C-PTY-10 a handoff nonce the random source cannot generate", () => {
  test.each([
    ["Claude", claude, () => startClaude({ cwd: claude.tempDir() })],
    ["Codex", codex, () => startCodex({ cwd: codex.tempDir() })],
  ] as const)("fails %s's start as pty_start_failed, before any PTY", async (_, fakes, start) => {
    fakes.installFakes();
    entropy.fails = true;
    await expect(start()).rejects.toMatchObject({
      code: "pty_start_failed",
      details: { cause: "entropy unavailable" },
    });
    expect(fakes.ptys).toEqual([]);
  });
});

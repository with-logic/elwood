/**
 * How a signal-survey scenario's recording is finished and saved (C-E2E-56, PRD §12): the raw
 * recording is saved even when saving the screen fails, and every failure is kept, the steps'
 * own first.
 */

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { SignalRecording } from "../../../e2e/survey/recorder.ts";
import { recordScenario } from "../../../e2e/survey/run.ts";

const target = { agent: "codex", version: "0.1.0", fileStem: "plain" } as const;
const brokenScreen = {
  terminal: {
    snapshot(): { readonly text: string } {
      throw new Error("screen unavailable");
    },
  },
};

describe("C-E2E-56 survey scenario recording", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  test("saves the raw recording when the screen cannot be saved, and keeps both failures", async () => {
    const root = mkdtempSync(join(tmpdir(), "elwood-run-"));
    dirs.push(root);
    vi.stubEnv("ELWOOD_SURVEY_RAW_DIR", join(root, "raw"));
    vi.stubEnv("ELWOOD_SURVEY_SCREENS_DIR", join(root, "screens"));
    const recording = new SignalRecording((text) => text, []);
    const run = recordScenario(
      recording,
      target,
      () => brokenScreen,
      () => Promise.reject(new Error("steps failed")),
    );
    const failure = await run.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(AggregateError);
    const messages = (failure as AggregateError).errors.map((error: Error) => error.message);
    expect(messages).toEqual(["steps failed", "screen unavailable"]);
    expect(existsSync(join(root, "raw", "codex-0.1.0", "plain.jsonl"))).toBe(true);
    expect(recording.raw().map(({ name }) => name)).toEqual(["failed"]);
  });

  test("rethrows a single failure as it was", async () => {
    const recording = new SignalRecording((text) => text, []);
    const failed = new Error("steps failed");
    await expect(
      recordScenario(
        recording,
        target,
        () => undefined,
        () => Promise.reject(failed),
      ),
    ).rejects.toBe(failed);
  });

  test("returns the scrubbed entries when the steps finish", async () => {
    const recording = new SignalRecording((text) => text, []);
    const entries = await recordScenario(
      recording,
      target,
      () => undefined,
      () => {
        recording.step("start");
        return Promise.resolve();
      },
    );
    expect(entries.map(({ name }) => name)).toEqual(["start"]);
  });
});

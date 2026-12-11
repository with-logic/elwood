/**
 * What a signal-survey recording must show and how a scenario's session is stopped (C-E2E-56,
 * PRD §12): only a record the CLI wrote counts as a session-log record, and a stop that was not
 * confirmed fails the run, keeps the scenario's own error and lets the runner refuse later ones.
 */

import { describe, expect, test, vi } from "vitest";
import type { SurveyEntry } from "../../../e2e/survey/entry.ts";
import { recordingReport, runThenStop } from "../../../e2e/survey/run.ts";
import { tailDiagnostic } from "../../../e2e/survey/transcript-tail.ts";

const hook = { atMs: 0, source: "hook", name: "Stop" } satisfies SurveyEntry;
const log = (name: string) => ({ atMs: 10, source: "log", name }) satisfies SurveyEntry;
const noRecord = "plain recorded no transcript record";

describe("C-E2E-56 survey recording report", () => {
  test("passes a recording with a hook and a record the CLI wrote", () => {
    const report = recordingReport([hook, log("user")], "plain", "transcript");
    expect(report.problems).toEqual([]);
    expect(report.firstProblem).toBeUndefined();
  });

  test.each(Object.values(tailDiagnostic))("does not count the tail's own %s report", (name) => {
    const report = recordingReport([hook, log(name)], "plain", "transcript");
    expect(report.problems).toEqual([noRecord]);
    expect(report.firstProblem).toBe("missing session-log record");
  });

  test("reports a recording with no hook", () => {
    const report = recordingReport([log("user")], "plain", "transcript");
    expect(report.problems).toEqual(["plain recorded no hook"]);
    expect(report.firstProblem).toBe("missing hook");
  });
});

describe("C-E2E-56 survey session stop", () => {
  const confirmed = () => Promise.resolve(true);
  const unconfirmed = () => Promise.resolve(false);

  test("returns the scenario's result once the stop is confirmed", async () => {
    const onUnconfirmed = vi.fn();
    await expect(runThenStop(() => Promise.resolve(7), confirmed, onUnconfirmed)).resolves.toBe(7);
    expect(onUnconfirmed).not.toHaveBeenCalled();
  });

  test("stops the session after a failed scenario and rethrows its error as it was", async () => {
    const failed = new Error("steps failed");
    const stop = vi.fn(confirmed);
    await expect(runThenStop(() => Promise.reject(failed), stop, vi.fn())).rejects.toBe(failed);
    expect(stop).toHaveBeenCalledOnce();
  });

  test("fails a passing scenario whose stop was not confirmed", async () => {
    const onUnconfirmed = vi.fn();
    await expect(runThenStop(() => Promise.resolve(7), unconfirmed, onUnconfirmed)).rejects.toThrow(
      "stop was not confirmed",
    );
    expect(onUnconfirmed).toHaveBeenCalledOnce();
  });

  test("keeps the scenario's error beside an unconfirmed stop", async () => {
    const failed = new Error("steps failed");
    const onUnconfirmed = vi.fn();
    const failure = await runThenStop(
      () => Promise.reject(failed),
      unconfirmed,
      onUnconfirmed,
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(AggregateError);
    const [first, second] = (failure as AggregateError).errors as Error[];
    expect(first).toBe(failed);
    expect(second?.message).toContain("stop was not confirmed");
    expect(onUnconfirmed).toHaveBeenCalledOnce();
  });
});

/** Tests the Codex updater canary's status labels without starting a CLI (C-CODEX-12). */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { failureStages } from "../../../scripts/canary/stages.ts";
import { currentPtyFactory, setPtyFactoryForTests } from "../../../src/runtime/seams.ts";
import { withNativeUpdateOffer } from "../../e2e/canary/codex-update.ts";
import type { CodexScenarioContext } from "../../e2e/survey/codex-survey.ts";
import { SignalRecording } from "../../e2e/survey/recorder.ts";
import { FakePty } from "../../helpers/fake-pty.ts";

const offer = readFileSync(
  new URL("../../fixtures/codex-0.174.0/update/offer-100x30.txt", import.meta.url),
  "utf8",
).replaceAll("\n", "\r\n");

type Outcome = {
  readonly input?: string;
  readonly errorCode?: string;
  readonly dismissal?: unknown;
  readonly noReady?: boolean;
};

async function observeFailure(
  { input, errorCode, dismissal, noReady }: Outcome,
  elapsedMs = 1_000,
): Promise<unknown> {
  const home = mkdtempSync(join(tmpdir(), "k8-outcome-"));
  const factory = currentPtyFactory();
  const options = { command: "", args: [], cwd: home, env: {}, size: { cols: 100, rows: 30 } };
  const native = new FakePty(options);
  setPtyFactoryForTests(() => native);
  vi.useFakeTimers();
  try {
    if (errorCode !== undefined)
      vi.spyOn(native, "write").mockImplementation(() => {
        throw Object.assign(new Error("private terminal error"), { code: errorCode });
      });
    const result = withNativeUpdateOffer(
      { name: "idle-escape", run: vi.fn() },
      vi.fn(),
      (setup) => {
        const project = { cwd: home, stateDir: home, sessionDir: () => home };
        const sandbox = {
          project,
          home,
          configPath: join(home, "config.toml"),
          dispose() {},
          restoreHome() {},
        };
        setup.prepare?.(project, sandbox);
        const pty = currentPtyFactory()(options);
        native.emitData(offer);
        if (input) pty.write(input);
        if (dismissal !== undefined)
          writeFileSync(
            join(home, "version.json"),
            JSON.stringify({ dismissed_version: dismissal }),
          );
        const session: Partial<CodexScenarioContext["session"]> = {
          waitForStatus() {
            return noReady
              ? Promise.reject(new Error("private status error"))
              : Promise.resolve("ready" as const);
          },
        };
        return setup.run({
          project,
          sandbox,
          session: session as CodexScenarioContext["session"],
          canary: true,
          recording: new SignalRecording((text) => text, [home]),
          resume: vi.fn<CodexScenarioContext["resume"]>(),
        });
      },
    );
    let failure: unknown;
    void result.catch((error: unknown) => {
      failure = error;
    });
    await vi.advanceTimersByTimeAsync(elapsedMs);
    return failure;
  } finally {
    vi.useRealTimers();
    setPtyFactoryForTests(factory);
    rmSync(home, { recursive: true, force: true });
  }
}

test.each([
  ["EBADF", 92],
  ["EIO", 93],
  ["EPIPE", 94],
  ["private unrecognized error code", 95],
] as const)("C-CODEX-12 reports a safe PTY failure before the Skip timeout (%s)", async (errorCode, stage) => {
  expect(await observeFailure({ input: "2", errorCode })).toHaveProperty(
    "reason",
    failureStages[stage],
  );
});

test("C-CODEX-12 reports refused input before the Skip timeout", async () => {
  expect(await observeFailure({ input: "1" })).toHaveProperty("reason", failureStages[91]);
});

test("C-CODEX-12 distinguishes an absent Skip from a write failure", async () => {
  expect(await observeFailure({}, 30_000)).toHaveProperty("reason", failureStages[96]);
});

test.each([
  [{ input: "2", dismissal: "99.0.0" }, 97],
  [{ input: "2", noReady: true }, 98],
  [{ input: "2", dismissal: { hidden: "private cache error" } }, 99],
] as const)("C-CODEX-12 distinguishes post-Skip failures (%s)", async (outcome, stage) => {
  expect(await observeFailure(outcome)).toHaveProperty("reason", failureStages[stage]);
});

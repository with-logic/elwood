/** Check the canary worker dispatches the native workspace proof on its supported case (C-E2E-28, C-E2E-29). */
import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { canaryCases } from "../../../e2e/canary/cases.ts";
import type { checkClaudePrivateOutput } from "../../../e2e/canary/claude-private-output.ts";
import type { verifyClaudeRenderer } from "../../../e2e/canary/claude-renderer.ts";
import type { verifyClaudeWorkspaceTrust } from "../../../e2e/canary/claude-workspace.ts";
import type { verifyCodexDaemonCleanup } from "../../../e2e/canary/codex-daemon.ts";
import type { withClaudeFidelity } from "../../../e2e/canary/config-fidelity.ts";
import type { withLiveSmoke } from "../../../e2e/canary/live-smoke.ts";
import { runCanaryCase } from "../../../e2e/canary/run.ts";
import type { ClaudeScenarioContext, surveyClaude } from "../../../e2e/survey/claude-survey.ts";
import { isSurveyEntry } from "../../../e2e/survey/entry.ts";

const dispatchMocks = vi.hoisted(() => ({
  privateOutput: vi.fn<typeof checkClaudePrivateOutput>(),
  verifyRenderer: vi.fn<typeof verifyClaudeRenderer>(),
  verifyWorkspace: vi.fn<typeof verifyClaudeWorkspaceTrust>(),
  surveyClaude: vi.fn<typeof surveyClaude>(),
}));
vi.mock("../../../e2e/canary/claude-private-output.ts", () => ({
  checkClaudePrivateOutput: dispatchMocks.privateOutput,
}));
// The scenario must exercise dispatch without starting a native scenario or reading a CLI home.
vi.mock("../../../e2e/canary/live-smoke.ts", () => ({
  withLiveSmoke: (() => async () => {}) satisfies typeof withLiveSmoke,
}));
vi.mock("../../../e2e/canary/config-fidelity.ts", () => ({
  withClaudeFidelity: ((setup) => setup) satisfies typeof withClaudeFidelity,
}));
vi.mock("../../../e2e/canary/claude-renderer.ts", () => ({
  verifyClaudeRenderer: dispatchMocks.verifyRenderer,
}));
vi.mock("../../../e2e/canary/claude-workspace.ts", () => ({
  verifyClaudeWorkspaceTrust: dispatchMocks.verifyWorkspace,
}));
vi.mock("../../../e2e/survey/claude-survey.ts", () => ({
  surveyClaude: dispatchMocks.surveyClaude,
}));
vi.mock("../../../e2e/exporting-zdotdir.ts", () => ({ notZsh: false }));
vi.mock("../../../e2e/pinned/claude.ts", () => ({ pinClaudeBinary: () => () => {} }));
// Guard native import boundaries: neither CLI's private home should load in an offline worker.
vi.mock("../../../e2e/claude-home.ts", () => {
  throw new Error("Offline dispatch loaded Claude home");
});
vi.mock("../../../e2e/codex-home.ts", () => {
  throw new Error("Offline dispatch loaded Codex home");
});
vi.mock("../../../e2e/pinned/codex.ts", () => ({ pinCodexBinary: vi.fn() }));
vi.mock("../../../e2e/canary/claude-model.ts", () => ({ verifyClaudeModelAndCompaction: vi.fn() }));
vi.mock("../../../e2e/canary/codex-daemon.ts", () => ({
  verifyCodexDaemonCleanup: vi.fn<typeof verifyCodexDaemonCleanup>(),
}));
vi.mock("../../../e2e/canary/codex-model.ts", () => ({ verifyCodexModelAndCompaction: vi.fn() }));
vi.mock("../../../e2e/canary/codex-high-trust.ts", () => ({
  verifyCodexHighTrustStartup: vi.fn(),
}));
vi.mock("../../../e2e/canary/codex-sign-in.ts", () => ({ verifySignedOutCodexKeyPage: vi.fn() }));
vi.mock("../../../e2e/canary/native-codex-startup.ts", () => ({
  surveyNativeCodexStartup: vi.fn(),
}));
vi.mock("../../../e2e/survey/codex-survey.ts", () => ({ surveyCodex: vi.fn() }));

test.each([
  ["startup-trust", "off", "2.1.329", 1],
  ["startup-trust", "off", "2.1.328", 0],
  ["startup-trust", "on", "2.1.345", 0],
  ["plain-turn", "off", "2.1.345", 0],
  ["plain-turn", "on", "2.1.345", 0],
] as const)("C-E2E-28 C-E2E-29 dispatches workspace proof for %s, mode %s, Claude %s", async (scenario, mode, version, calls) => {
  vi.clearAllMocks();
  const item = canaryCases.find((candidate) => candidate.id === `claude/${scenario}/${mode}`);
  if (!item) throw new Error("Canary case missing");
  const capture = new URL(
    `../../../fixtures/claude-2.1.341/signals/${scenario}.code-mode-${mode}.jsonl`,
    import.meta.url,
  );
  const entries = readFileSync(capture, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => {
      const entry: unknown = JSON.parse(line);
      if (!isSurveyEntry(entry)) throw new Error("Invalid survey entry");
      return entry;
    });
  const unused = (): never => {
    throw new Error("Offline dispatch touched the native session");
  };
  const context: ClaudeScenarioContext = {
    canary: true,
    get project() {
      return unused();
    },
    get session() {
      return unused();
    },
    get recording() {
      return unused();
    },
    resume: unused,
  };
  dispatchMocks.surveyClaude.mockImplementation(async (_version, setup) => {
    await setup.run(context);
    return entries;
  });
  const stopFailure = new Error("unconfirmed native stop");
  dispatchMocks.verifyWorkspace.mockImplementation((mark) => {
    mark("decision smoke: Claude workspace cleanup");
    return Promise.reject(stopFailure);
  });
  const report = vi.fn<Parameters<typeof runCanaryCase>[3]>();
  const result = runCanaryCase(item, "/offline/claude", version, report);
  if (calls) {
    await expect(result).rejects.toBe(stopFailure);
    expect(report.mock.calls).toEqual([["decision smoke: Claude workspace cleanup"]]);
  } else {
    await expect(result).resolves.toBeUndefined();
    expect(report).not.toHaveBeenCalled();
  }
  expect(dispatchMocks.verifyWorkspace).toHaveBeenCalledTimes(calls);
  expect(dispatchMocks.privateOutput).toHaveBeenCalledTimes(
    scenario === "plain-turn" && mode === "off" ? 1 : 0,
  );
  if (scenario === "plain-turn" && mode === "off")
    expect(dispatchMocks.verifyRenderer).toHaveBeenCalledExactlyOnceWith("/offline/claude", "off");
  else expect(dispatchMocks.verifyRenderer).not.toHaveBeenCalled();
});

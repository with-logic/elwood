/** The native trust checks added to daily canary workers (C-E2E-47, C-E2E-51, C-E2E-57). */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import type { ElwoodTrustDialogRequest } from "../../../../src/index.ts";
import { createHeadlessTerminal } from "../../../../src/terminal/headless.ts";
import { verifyCodexDaemonCleanup } from "../../../e2e/canary/codex-daemon.ts";
import { verifyCodexHighTrustStartup } from "../../../e2e/canary/codex-high-trust.ts";
import { verifySignedOutCodexKeyPage } from "../../../e2e/canary/codex-sign-in.ts";
import { checkFolderBack } from "../../../e2e/canary/folder-back.ts";
import { withLiveSmoke } from "../../../e2e/canary/live-smoke.ts";
import { surveyNativeCodexStartup } from "../../../e2e/canary/native-codex-startup.ts";
import { runCanaryCase } from "../../../e2e/canary/run.ts";
import { claudeTrustState } from "../../../e2e/survey/claude-scenarios.ts";
import {
  codexScenarios,
  codexTrustState,
  prepareUntrustedCodex,
} from "../../../e2e/survey/codex-scenarios.ts";
import { type CodexScenario, surveyCodex } from "../../../e2e/survey/codex-survey.ts";
import { capturedFrame } from "../../../helpers/captured-frames.ts";
import { tempDir } from "../../../helpers/tmp.ts";

vi.mock("../../../e2e/canary/native-codex-startup.ts", () => ({
  surveyNativeCodexStartup: vi.fn(),
}));
vi.mock("../../../e2e/canary/codex-startup.ts", () => ({
  withConfiguredStartup: (
    scenario: CodexScenario,
    _mark: unknown,
    run: (scenario: CodexScenario) => unknown,
  ) => run(scenario),
}));
vi.mock("../../../e2e/canary/codex-daemon.ts", () => ({ verifyCodexDaemonCleanup: vi.fn() }));
vi.mock("../../../e2e/canary/codex-high-trust.ts", () => ({
  verifyCodexHighTrustStartup: vi.fn(),
}));
vi.mock("../../../e2e/canary/codex-sign-in.ts", () => ({ verifySignedOutCodexKeyPage: vi.fn() }));
vi.mock("../../../e2e/exporting-zdotdir.ts", () => ({ notZsh: false }));
vi.mock("../../../e2e/pinned/claude.ts", () => ({ pinClaudeBinary: vi.fn() }));
vi.mock("../../../e2e/pinned/codex.ts", () => ({ pinCodexBinary: () => () => {} }));
vi.mock("../../../e2e/survey/claude-survey.ts", () => ({ surveyClaude: vi.fn() }));
vi.mock("../../../e2e/survey/codex-survey.ts", () => ({ surveyCodex: vi.fn() }));

test.each([
  ["startup-trust", "0.158.0", true],
  ["startup-trust", "0.157.0", false],
  ["plain-turn", "0.175.0", false],
  ["resume", "0.175.0", false],
] as const)("the %s canary on %s runs its supported native checks", async (scenario, version, daemon) => {
  vi.mocked(verifySignedOutCodexKeyPage).mockClear();
  vi.mocked(verifyCodexHighTrustStartup).mockClear();
  vi.mocked(verifyCodexDaemonCleanup).mockClear();
  const stop = new Error("captured survey options");
  const run = vi
    .mocked(scenario === "startup-trust" ? surveyNativeCodexStartup : surveyCodex)
    .mockRejectedValueOnce(stop);
  await expect(
    runCanaryCase(
      { agent: "codex", scenario, id: `codex/${scenario}` },
      "/test/bin/codex",
      version,
      () => {},
    ),
  ).rejects.toBe(stop);
  expect(verifySignedOutCodexKeyPage).toHaveBeenCalledTimes(scenario === "startup-trust" ? 1 : 0);
  expect(vi.mocked(verifyCodexDaemonCleanup).mock.calls).toEqual(
    daemon ? [["/test/bin/codex"]] : [],
  );
  expect(verifyCodexHighTrustStartup).toHaveBeenCalledTimes(scenario === "startup-trust" ? 1 : 0);
  const [, wrapped, canary] = run.mock.lastCall!;
  expect(canary?.beforeRecording).toBe(scenario === "startup-trust" ? checkFolderBack : undefined);
  if (scenario === "plain-turn") {
    const cwd = tempDir();
    const home = tempDir();
    const project = {
      cwd,
      stateDir: join(cwd, ".state"),
      sessionDir: (id: string) => join(cwd, ".state", "sessions", id),
    };
    const configPath = join(home, "config.toml");
    const config = 'model = "gpt-6-luna"\n';
    writeFileSync(configPath, config);
    wrapped.prepare?.(project, { project, home, configPath, dispose() {}, restoreHome() {} });
    expect(existsSync(join(cwd, ".git"))).toBe(true);
    expect(readFileSync(configPath, "utf8")).toMatch(
      /^model = "gpt-6-luna"[\s\S]+\[\[hooks\.SessionStart\]\][\s\S]+elwood-user-hook-fired/,
    );
  } else {
    expect(wrapped.prepare).toBe(scenario === "resume" ? undefined : prepareUntrustedCodex);
  }
  // Even after the canary runs, the record-only plain turn keeps its original folder.
  expect(codexScenarios.find((item) => item.name === "plain-turn")?.prepare).toBeUndefined();
});

const folder: ElwoodTrustDialogRequest = {
  agent: "codex",
  kind: "trust",
  elwoodSessionId: "one",
  id: "folder",
  label: "workspace_trust",
  targetPath: "/project",
  targetScope: "folder",
  text: "Folder access",
  choices: [
    { id: "safe", label: "Trust" },
    { id: "decline", label: "Back" },
  ],
};

test.each([
  "center",
  "ready center",
  "composer",
  "missing prompt",
  "missing Back",
  "rejected answer",
] as const)("C-E2E-51 the live Back probe checks the actual destination (%s)", async (outcome) => {
  const terminal = createHeadlessTerminal({ cols: 100, rows: 40 }, () => {});
  try {
    const answerDialog = vi.fn(async () => {
      if (outcome === "rejected answer") throw new Error("decline failed");
      const text = ["center", "ready center"].includes(outcome)
        ? capturedFrame("codex-0.175.0/trust/command-center-w100")
        : "› ";
      await terminal.writeOutput(text.replaceAll("\n", "\r\n"));
    });
    const result = checkFolderBack({
      status: outcome === "ready center" ? "ready" : "blocked",
      terminal,
      answerDialog,
      listDialogs: () =>
        outcome === "missing prompt"
          ? Promise.reject(new Error("private CLI text"))
          : Promise.resolve([outcome === "missing Back" ? { ...folder, choices: [] } : folder]),
    });
    if (outcome === "center") await expect(result).resolves.toBeUndefined();
    else {
      const reasons = {
        "missing prompt": "Folder access prompt",
        "missing Back": "Folder access Back choice",
        "rejected answer": "Folder access Back answer",
        "ready center": "Folder access Back did not open the command center",
        composer: "Folder access Back did not open the command center",
      };
      await expect(result).rejects.toThrow(`decision smoke: ${reasons[outcome]}`);
    }
    if (outcome === "missing Back" || outcome === "missing prompt")
      expect(answerDialog).not.toHaveBeenCalled();
    else
      expect(answerDialog).toHaveBeenCalledExactlyOnceWith("folder", "decline", {
        timeoutMs: 15_000,
      });
  } finally {
    terminal.dispose();
  }
});

test.each([
  "claude",
  "codex",
] as const)("%s plain-turn requires the native trust entry for the same fresh workspace", async (agent) => {
  const home = tempDir();
  const cwd = tempDir();
  vi.stubEnv("CLAUDE_CONFIG_DIR", home);
  try {
    const context = {
      project: { cwd },
      get session(): never {
        throw new Error("no CLI needed");
      },
    };
    const rendered = vi.fn(async () => {});
    const check = withLiveSmoke(
      agent,
      { name: "plain-turn", run: async () => {} },
      () => {},
      () =>
        agent === "claude"
          ? claudeTrustState(cwd).trustAccepted
          : codexTrustState(home, cwd).trustLevel === "trusted",
      rendered,
    );
    for (const project of ["/other", cwd]) {
      if (agent === "claude")
        writeFileSync(
          join(home, ".claude.json"),
          JSON.stringify({ projects: { [project]: { hasTrustDialogAccepted: true } } }),
        );
      else
        writeFileSync(
          join(home, "config.toml"),
          `[projects.${JSON.stringify(project)}]\ntrust_level = "trusted"\n`,
        );
      if (project === cwd) await expect(check(context)).resolves.toBeUndefined();
      else await expect(check(context)).rejects.toThrow("autotrust did not persist");
      expect(rendered).toHaveBeenCalledTimes(project === cwd ? 1 : 0);
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

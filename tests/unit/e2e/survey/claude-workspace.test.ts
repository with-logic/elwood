/** Check which native side effects certify a Claude workspace trust decision (C-E2E-28, C-E2E-29). */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import type { RunningStage } from "../../../../scripts/canary/stages.ts";
import {
  type ClaudeSessionApi,
  ElwoodError,
  type listClaudeModels,
  type startClaude,
} from "../../../../src/index.ts";
import { verifyClaudeWorkspaceTrust } from "../../../e2e/canary/claude-workspace.ts";
import type { cleanup, makeProject } from "../../../e2e/helpers.ts";
import { tempDir } from "../../../helpers/tmp.ts";

type WorkspaceSession = Pick<ClaudeSessionApi, "listDialogs" | "waitForStatus">;
type StartWorkspaceSession = (...args: Parameters<typeof startClaude>) => Promise<WorkspaceSession>;

const canaryMocks = vi.hoisted(() => ({
  makeProject: vi.fn<typeof makeProject>(),
  listClaudeModels: vi.fn<typeof listClaudeModels>(),
  startClaude: vi.fn<StartWorkspaceSession>(),
  cleanup: vi.fn<typeof cleanup>(),
}));
vi.mock("../../../../src/index.ts", async (original) => ({
  ...(await original<typeof import("../../../../src/index.ts")>()),
  listClaudeModels: canaryMocks.listClaudeModels,
  startClaude: canaryMocks.startClaude,
}));
vi.mock("../../../e2e/helpers.ts", () => ({
  makeProject: canaryMocks.makeProject,
  cleanup: canaryMocks.cleanup,
  waitFor: async (check: () => unknown, label: string) => {
    const value = await check();
    if (!value) throw new Error(label);
    return value;
  },
}));

test.each([
  ["scoped approval", undefined, 2, "Claude per-server MCP consent"],
  [
    "probe listed models",
    "the probe listed models from an untrusted project",
    0,
    "Claude workspace probe refusal",
  ],
  ["probe teardown failed", "refused", 0, "Claude workspace cleanup"],
  ["probe ran code", "the refused probe ran project code", 0, "Claude workspace probe refusal"],
  [
    "workspace already trusted",
    "listed workspace trust request",
    1,
    "Claude pending workspace trust",
  ],
  ["listed wrong workspace", "listed trust target", 1, "Claude pending workspace trust"],
  [
    "code before approval",
    "project code ran before workspace approval",
    1,
    "Claude pending workspace trust",
  ],
  ["manual stop failed", "stop was not confirmed", 1, "Claude workspace cleanup"],
  [
    "wrong target and failed stop",
    "scenario and its session's stop failed",
    1,
    "Claude workspace cleanup",
  ],
  [
    "plugin never ran",
    "workspace hook, plugin and MCP server",
    2,
    "Claude trusted project markers",
  ],
  [
    "all future servers enabled",
    "consent extended to future MCP servers",
    2,
    "Claude per-server MCP consent",
  ],
] as const)("C-E2E-28 C-E2E-29 workspace trust canary checks %s", async (condition, failure, starts, lastStage) => {
  vi.clearAllMocks();
  const cwd = tempDir("elwood-canary-workspace-");
  const originalZdotdir = process.env["ZDOTDIR"];
  const startedSessions: WorkspaceSession[] = [];
  const launchZdotdirs: (string | undefined)[] = [];
  canaryMocks.makeProject.mockReturnValue({
    cwd,
    stateDir: join(cwd, ".state"),
    sessionDir: (id) => join(cwd, ".state", id),
  });
  canaryMocks.listClaudeModels.mockImplementation(() => {
    launchZdotdirs.push(process.env["ZDOTDIR"]);
    if (condition === "probe listed models") return Promise.resolve([]);
    if (condition === "probe ran code") writeFileSync(join(cwd, "plugin-hook-ran"), "");
    const refusal = new ElwoodError("claude_start_failed", "refused", {
      category: "workspace_hooks",
    });
    if (condition === "probe teardown failed") refusal.cause = "probe_teardown_failed:EPERM";
    return Promise.reject(refusal);
  });
  canaryMocks.startClaude.mockImplementation(({ autotrust }) => {
    launchZdotdirs.push(process.env["ZDOTDIR"]);
    const session: WorkspaceSession = {
      listDialogs: () => {
        if (autotrust) throw new Error("Unexpected manual check in trusted session");
        if (condition === "code before approval") writeFileSync(join(cwd, "plugin-hook-ran"), "");
        if (condition === "workspace already trusted") return Promise.resolve([]);
        const wrongTarget =
          condition === "listed wrong workspace" || condition === "wrong target and failed stop";
        return Promise.resolve([
          {
            id: "workspace-trust",
            agent: "claude",
            kind: "trust",
            elwoodSessionId: "session",
            label: "workspace_trust",
            targetScope: "folder",
            targetPath: wrongTarget ? "/" : realpathSync(cwd),
            text: "Trust this folder?",
            choices: [{ id: "yes", label: "Yes, I trust this folder" }],
            disclosesHooks: true,
          },
        ] as const);
      },
      waitForStatus: (matches) => {
        if (!(autotrust && matches("ready"))) throw new Error("Unexpected readiness check");
        for (const marker of ["workspace-hook-ran", "mcp-server-started"])
          writeFileSync(join(cwd, marker), "");
        if (condition !== "plugin never ran") writeFileSync(join(cwd, "plugin-hook-ran"), "");
        writeFileSync(
          join(cwd, ".claude/settings.local.json"),
          JSON.stringify({
            enabledMcpjsonServers: ["probe"],
            ...(condition === "all future servers enabled" && { enableAllProjectMcpServers: true }),
          }),
        );
        return Promise.resolve("ready");
      },
    };
    startedSessions.push(session);
    return Promise.resolve(session);
  });
  canaryMocks.cleanup.mockResolvedValue(
    condition !== "manual stop failed" && condition !== "wrong target and failed stop",
  );
  const mark = vi.fn<(stage: RunningStage) => void>();
  const result = verifyClaudeWorkspaceTrust(mark);
  if (condition === "wrong target and failed stop") {
    await expect(result).rejects.toMatchObject({
      errors: [
        expect.objectContaining({ message: expect.stringContaining("listed trust target") }),
        expect.objectContaining({ message: expect.stringContaining("stop was not confirmed") }),
      ],
    });
  } else if (condition === "probe teardown failed") {
    await expect(result).rejects.toMatchObject({
      code: "claude_start_failed",
      cause: "probe_teardown_failed:EPERM",
    });
  } else if (failure) await expect(result).rejects.toThrow(failure);
  else await expect(result).resolves.toBeUndefined();
  expect(mark).toHaveBeenLastCalledWith(`decision smoke: ${lastStage}`);
  expect(canaryMocks.startClaude.mock.calls.map(([options]) => options.autotrust)).toEqual(
    [false, true].slice(0, starts),
  );
  expect(canaryMocks.cleanup).toHaveBeenCalledTimes(starts);
  for (const [index, session] of startedSessions.entries())
    expect(canaryMocks.cleanup.mock.calls[index]?.[0]).toBe(session);
  const pinned = join(cwd, "zdotdir");
  expect(launchZdotdirs).toEqual(new Array<string>(starts + 1).fill(pinned));
  expect(readFileSync(join(pinned, ".zlogin"), "utf8").trimEnd()).toMatch(
    /export CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=0$/,
  );
  expect(process.env["ZDOTDIR"]).toBe(originalZdotdir);
});

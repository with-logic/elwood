/** Check which native side effects certify a Claude workspace trust decision (C-E2E-28, C-E2E-29). */
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { ElwoodError } from "../../../../src/index.ts";
import { verifyClaudeWorkspaceTrust } from "../../../e2e/canary/claude-workspace.ts";

const native = vi.hoisted(() => ({
  makeProject: vi.fn(),
  listClaudeModels: vi.fn(),
  startClaude: vi.fn(),
  cleanup: vi.fn(),
}));
vi.mock("../../../../src/index.ts", async (original) => ({
  ...(await original<typeof import("../../../../src/index.ts")>()),
  listClaudeModels: native.listClaudeModels,
  startClaude: native.startClaude,
}));
vi.mock("../../../e2e/helpers.ts", () => ({
  makeProject: native.makeProject,
  cleanup: native.cleanup,
  waitFor: async (check: () => unknown, label: string) => {
    const value = await check();
    if (!value) throw new Error(label);
    return value;
  },
}));

test.each([
  ["scoped approval", undefined, 2],
  ["probe teardown failed", "refused", 0],
  ["probe ran code", "the refused probe ran project code", 0],
  ["workspace already trusted", "listed workspace trust request", 1],
  ["listed wrong workspace", "listed trust target", 1],
  ["code before approval", "project code ran before workspace approval", 1],
  ["manual stop failed", "stop was not confirmed", 1],
  ["wrong target and failed stop", "scenario and its session's stop failed", 1],
  ["plugin never ran", "workspace hook, plugin and MCP server", 2],
  ["missing auto workspace answer", "both trust answers", 2],
  ["all future servers enabled", "consent extended to future MCP servers", 2],
] as const)("workspace trust canary checks %s", async (condition, failure, starts) => {
  vi.clearAllMocks();
  const cwd = mkdtempSync(join(homedir(), "project-"));
  const originalZdotdir = process.env["ZDOTDIR"];
  const launchZdotdirs: (string | undefined)[] = [];
  native.makeProject.mockReturnValue({ cwd, stateDir: join(cwd, ".state") });
  native.listClaudeModels.mockImplementation(() => {
    launchZdotdirs.push(process.env["ZDOTDIR"]);
    if (condition === "probe ran code") writeFileSync(join(cwd, "plugin-hook-ran"), "");
    const refusal = new ElwoodError("claude_start_failed", "refused", {
      category: "workspace_hooks",
    });
    if (condition === "probe teardown failed") refusal.cause = "probe_teardown_failed:EPERM";
    return Promise.reject(refusal);
  });
  native.startClaude.mockImplementation(({ autotrust }: { autotrust: boolean }) => {
    launchZdotdirs.push(process.env["ZDOTDIR"]);
    if (!autotrust)
      return {
        listDialogs: () => {
          if (condition === "code before approval") writeFileSync(join(cwd, "plugin-hook-ran"), "");
          if (condition === "workspace already trusted") return [];
          const wrongTarget =
            condition === "listed wrong workspace" || condition === "wrong target and failed stop";
          return [
            {
              label: "workspace_trust",
              targetPath: wrongTarget ? "/" : realpathSync(cwd),
              disclosesHooks: true,
            },
          ];
        },
      };
    return {
      on: (_: string, emit: (event: { kind: string; label: string }) => void) => {
        if (condition !== "missing auto workspace answer")
          emit({ kind: "startup_prompt", label: "workspace_trust" });
        emit({ kind: "startup_prompt", label: "mcp_trust" });
      },
      waitForStatus: () => {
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
      },
    };
  });
  native.cleanup.mockResolvedValue(
    condition !== "manual stop failed" && condition !== "wrong target and failed stop",
  );
  const result = verifyClaudeWorkspaceTrust();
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
  expect(native.startClaude.mock.calls.map(([options]) => options.autotrust)).toEqual(
    [false, true].slice(0, starts),
  );
  expect(native.cleanup).toHaveBeenCalledTimes(starts);
  const pinned = join(cwd, "zdotdir");
  expect(launchZdotdirs).toEqual(new Array<string>(starts + 1).fill(pinned));
  expect(readFileSync(join(pinned, ".zlogin"), "utf8").trimEnd()).toMatch(
    /export CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=0$/,
  );
  expect(process.env["ZDOTDIR"]).toBe(originalZdotdir);
});

/** Exercises project code before and after real Claude workspace trust (C-E2E-28, C-E2E-29). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: These are the canary worker's live assertions.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isRecord } from "../../../src/core/predicates.ts";
import {
  type ClaudeSessionApi,
  ElwoodError,
  listClaudeModels,
  startClaude,
} from "../../../src/index.ts";
import { shellQuote } from "../../../src/runtime/shell.ts";
import { useExportingZdotdir } from "../exporting-zdotdir.ts";
import { cleanup, makeProject, waitFor } from "../helpers.ts";
import { runThenStop } from "../survey/run.ts";

function writeJson(path: string, body: object): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(body));
}

function markerHook(marker: string) {
  return {
    SessionStart: [{ hooks: [{ type: "command", command: `touch ${shellQuote(marker)}` }] }],
  };
}

/** Check that the probe leaves project code dormant, then grant consent in that same project. */
export async function verifyClaudeWorkspaceTrust(): Promise<void> {
  const { cwd, stateDir } = makeProject("claude");
  const restore = useExportingZdotdir(cwd, "export CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=0");
  try {
    await checkWorkspace(cwd, stateDir);
  } finally {
    restore();
  }
}

async function checkWorkspace(cwd: string, stateDir: string): Promise<void> {
  const hook = join(cwd, "workspace-hook-ran");
  const plugin = join(cwd, "plugin-hook-ran");
  const server = join(cwd, "mcp-server-started");
  const markers = [hook, plugin, server];
  const marketplace = join(cwd, "marketplace");
  const pluginRoot = join(marketplace, "elwood-probe");
  writeJson(join(marketplace, ".claude-plugin/marketplace.json"), {
    name: "elwood-local",
    owner: { name: "elwood" },
    plugins: [{ name: "elwood-probe", source: "./elwood-probe", description: "probe" }],
  });
  writeJson(join(pluginRoot, ".claude-plugin/plugin.json"), {
    name: "elwood-probe",
    version: "0.0.1",
    description: "probe",
  });
  writeJson(join(pluginRoot, "hooks/hooks.json"), { hooks: markerHook(plugin) });
  writeJson(join(cwd, ".claude/settings.json"), {
    hooks: markerHook(hook),
    permissions: { allow: ["Bash(ls:*)"] },
    extraKnownMarketplaces: {
      "elwood-local": { source: { source: "directory", path: marketplace } },
    },
    enabledPlugins: { "elwood-probe@elwood-local": true },
  });
  writeJson(join(cwd, ".mcp.json"), {
    mcpServers: { probe: { command: "touch", args: [server] } },
  });

  await listClaudeModels({ cwd, stateDir }).then(
    () => assert.fail("the probe listed models from an untrusted project"),
    (error: unknown) => {
      if (!(error instanceof ElwoodError) || error.cause !== undefined) throw error;
      assert.equal(error.code, "claude_start_failed");
      assert.deepEqual(error.details, { category: "workspace_hooks" });
    },
  );
  assert.deepEqual(markers.filter(existsSync), [], "the refused probe ran project code");

  async function checkSession(
    autotrust: boolean,
    check: (session: ClaudeSessionApi) => Promise<void>,
  ) {
    const session = await startClaude({ cwd, stateDir, autotrust });
    await runThenStop(
      () => check(session),
      () => cleanup(session),
      () => {
        // An unconfirmed stop rejects this check and ends the isolated worker.
      },
    );
  }

  // The public dialog API lists the workspace gate. Only autotrust answers the native MCP gate.
  await checkSession(false, async (session) => {
    const request = await waitFor(
      async () => (await session.listDialogs())[0],
      "listed workspace trust request",
      60_000,
    );
    assert.equal(request.label, "workspace_trust");
    assert.equal(request.targetPath, realpathSync(cwd), "listed trust target");
    assert.equal(request.disclosesHooks, true, "the workspace discloses its hooks");
    assert.deepEqual(markers.filter(existsSync), [], "project code ran before workspace approval");
  });
  await checkSession(true, async (session) => {
    const answers: string[] = [];
    session.on("activity", (event) => {
      if (event.kind === "startup_prompt") answers.push(String(event.label));
    });
    await session.waitForStatus((status) => status === "ready", 120_000);
    await waitFor(() => markers.every(existsSync), "workspace hook, plugin and MCP server", 30_000);
    await waitFor(() => answers.length >= 2, "both trust answers", 30_000);
    assert.deepEqual(answers, ["workspace_trust", "mcp_trust"]);
    const local: unknown = JSON.parse(
      readFileSync(join(cwd, ".claude/settings.local.json"), "utf8"),
    );
    assert.ok(isRecord(local));
    assert.deepEqual(local["enabledMcpjsonServers"], ["probe"]);
    assert.equal(
      local["enableAllProjectMcpServers"],
      undefined,
      "consent extended to future MCP servers",
    );
  });
}

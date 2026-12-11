/** Exercises project code before and after real Claude workspace trust (C-E2E-28, C-E2E-29). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: These are the canary worker's live assertions.
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { RunningStage } from "../../../scripts/canary/stages.ts";
import { isRecord } from "../../../src/core/predicates.ts";
import {
  type ClaudeSessionApi,
  ElwoodError,
  listClaudeModels,
  startClaude,
} from "../../../src/index.ts";
import { useExportingZdotdir } from "../exporting-zdotdir.ts";
import { cleanup, type E2eProject, makeProject, waitFor } from "../helpers.ts";
import { runThenStop } from "../survey/run.ts";
import { configureClaudeWorkspace } from "./claude-workspace-project.ts";

type MarkStage = (stage: RunningStage) => void;
type Workspace = Pick<E2eProject, "cwd" | "stateDir">;
// The native dialog must paint and verify before the manual session can list it.
const listTimeoutMs = 60_000;
// Includes both workspace and MCP trust gates before the first usable composer.
const readyTimeoutMs = 120_000;
// Hooks and MCP server startup can finish after the trusted composer appears.
const markerTimeoutMs = 30_000;

/** Check that the probe leaves project code dormant, then grant consent in that same project. */
export async function verifyClaudeWorkspaceTrust(mark: MarkStage): Promise<void> {
  mark("decision smoke: Claude workspace fixture");
  const { cwd, stateDir } = makeProject("claude");
  const restore = useExportingZdotdir(cwd, "export CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=0");
  try {
    const markers = configureClaudeWorkspace(cwd);
    mark("decision smoke: Claude workspace probe refusal");
    await checkProbeRefusal({ cwd, stateDir }, markers, mark);

    mark("decision smoke: Claude pending workspace trust");
    await checkSession({ cwd, stateDir, autotrust: false }, mark, (session) =>
      checkPendingRequest(session, cwd, markers),
    );
    // The workspace request is public. Only autotrust answers the subsequent MCP gate.
    mark("decision smoke: Claude trusted workspace readiness");
    await checkSession({ cwd, stateDir, autotrust: true }, mark, (session) =>
      checkTrustedProject(session, cwd, markers, mark),
    );
  } finally {
    restore();
  }
}

async function checkProbeRefusal(project: Workspace, markers: readonly string[], mark: MarkStage) {
  await listClaudeModels(project).then(
    () => assert.fail("the probe listed models from an untrusted project"),
    (error: unknown) => {
      if (!(error instanceof ElwoodError)) throw error;
      if (error.cause !== undefined) {
        if (typeof error.cause === "string" && error.cause.startsWith("probe_teardown_failed:"))
          mark("decision smoke: Claude workspace cleanup");
        throw error;
      }
      assert.equal(error.code, "claude_start_failed");
      assert.deepEqual(error.details, { category: "workspace_hooks" });
    },
  );
  assert.deepEqual(markers.filter(existsSync), [], "the refused probe ran project code");
}

async function checkSession(
  options: Workspace & { readonly autotrust: boolean },
  mark: MarkStage,
  check: (session: ClaudeSessionApi) => Promise<void>,
) {
  const session = await startClaude(options);
  await runThenStop(
    () => check(session),
    () => cleanup(session),
    () => mark("decision smoke: Claude workspace cleanup"),
  );
}

async function checkPendingRequest(
  session: ClaudeSessionApi,
  cwd: string,
  markers: readonly string[],
) {
  const request = await waitFor(
    async () => (await session.listDialogs())[0],
    "listed workspace trust request",
    listTimeoutMs,
  );
  assert.equal(request.label, "workspace_trust");
  assert.equal(request.targetPath, realpathSync(cwd), "listed trust target");
  assert.equal(request.disclosesHooks, true, "the workspace discloses its hooks");
  assert.deepEqual(markers.filter(existsSync), [], "project code ran before workspace approval");
}

async function checkTrustedProject(
  session: ClaudeSessionApi,
  cwd: string,
  markers: readonly string[],
  mark: MarkStage,
) {
  await session.waitForStatus((status) => status === "ready", readyTimeoutMs);
  mark("decision smoke: Claude trusted project markers");
  await waitFor(
    () => markers.every(existsSync),
    "workspace hook, plugin and MCP server",
    markerTimeoutMs,
  );
  mark("decision smoke: Claude per-server MCP consent");
  const local: unknown = JSON.parse(readFileSync(join(cwd, ".claude/settings.local.json"), "utf8"));
  assert.ok(isRecord(local));
  assert.deepEqual(local["enabledMcpjsonServers"], ["probe"]);
  assert.equal(
    local["enableAllProjectMcpServers"],
    undefined,
    "consent extended to future MCP servers",
  );
}

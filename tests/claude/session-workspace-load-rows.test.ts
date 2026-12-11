/** Replay Claude 2.1.332 workspace disclosures through automatic trust and readiness (C-E2E-28, C-E2E-29). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Each case checks the same workspace answer before its own successor.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { isRecord } from "../../src/core/predicates.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import {
  atLaunchPath,
  claudeMcpServerPrompt,
  selectClaudeWorkspaceTrustYes,
  selectUseThisServer,
} from "../helpers/claude-workspace-trust-screen.ts";
import { start } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

const selectYes = "\x1b[H\x1b[B";
const workspaceWrites = [selectYes, `${selectYes}\r`];

// The 2.1.341 startup survey records SessionStart just after the trust screen clears.
function recordedSessionStart() {
  const capture = new URL(
    "../fixtures/claude-2.1.341/signals/startup-trust.code-mode-off.jsonl",
    import.meta.url,
  );
  for (const line of readFileSync(capture, "utf8").trimEnd().split("\n")) {
    const row: unknown = JSON.parse(line);
    if (
      isSurveyEntry(row) &&
      row.source === "hook" &&
      row.name === "SessionStart" &&
      isRecord(row.detail)
    )
      return row.detail;
  }
  throw new Error("Missing recorded SessionStart");
}
const startup = recordedSessionStart();

async function answerWorkspace(fixture: string) {
  const { session, paint, draw, writes, activities, statuses } = await start({ autotrust: true });
  const answers = () =>
    activities.filter((event) => event.kind === "startup_prompt").map((event) => event.label);
  const workspace = atLaunchPath(capturedFrame(`claude-2.1.332/trust/${fixture}`), session.cwd);
  await paint(workspace);
  await vi.advanceTimersByTimeAsync(100);
  expect(writes()).toEqual([selectYes]);
  expect(answers()).toEqual([]);
  await paint(selectClaudeWorkspaceTrustYes(workspace));
  await vi.advanceTimersByTimeAsync(100);
  expect(writes()).toEqual(workspaceWrites);
  const paintComposerAndReachReady = async () => {
    await draw(`\x1b[2J\x1b[H${claudeTty(claudeComposer)}`);
    const hook = {
      ...startup,
      cwd: session.cwd,
      transcript_path: join(session.cwd, "transcript.jsonl"),
    };
    expect((await ptys[0]!.dispatchHook(session.elwoodSessionId, hook)).exitCode).toBe(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(session.status).toBe("ready");
  };
  return { paintComposerAndReachReady, paint, writes, answers, statuses };
}

test.each([
  ["C-E2E-28", ".claude/settings.json hooks", "workspace-hooks-120"],
  ["C-E2E-28", ".claude/settings.local.json hooks", "workspace-hooks-local-120"],
  ["C-E2E-29", "plugin settings", "workspace-settings-120"],
  ["C-E2E-29", "one pre-approved tool permission", "workspace-permissions-one-120"],
])("%s autotrust answers %s once and reaches the composer", async (_, _name, fixture) => {
  const { paintComposerAndReachReady, writes, answers } = await answerWorkspace(fixture);
  await paintComposerAndReachReady();
  expect(answers()).toEqual(["workspace_trust"]);
  expect(writes()).toEqual(workspaceWrites);
});

test("C-E2E-29 autotrust answers the workspace then approves the single MCP server before ready", async () => {
  const { paintComposerAndReachReady, paint, writes, answers, statuses } =
    await answerWorkspace("workspace-mcp-120");
  const home = "\x1b[H";
  await paint(claudeMcpServerPrompt.trimEnd());
  await vi.advanceTimersByTimeAsync(100);
  expect(writes()).toEqual([...workspaceWrites, home]);
  expect(answers()).toEqual(["workspace_trust"]);
  await paint(selectUseThisServer(claudeMcpServerPrompt).trimEnd());
  await vi.advanceTimersByTimeAsync(100);
  const bothWrites = [...workspaceWrites, home, `${home}\r`];
  expect(writes()).toEqual(bothWrites);
  expect(statuses).not.toContain("ready");
  await paintComposerAndReachReady();
  expect(answers()).toEqual(["workspace_trust", "mcp_trust"]);
  expect(writes()).toEqual(bothWrites);
});

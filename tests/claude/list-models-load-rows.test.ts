/**
 * The model probe's refusals of load rows and extension prompts (PRD §5.3, §10, C-CLAUDE-29):
 * each rejects with `claude_start_failed`, its own `details.category`, and a message that names
 * why and the remedy, writes nothing, and tears the probe down.
 */
import { afterEach, expect, test, vi } from "vitest";
import * as probeTrust from "../../src/claude/probe-trust.ts";
import { GateDeadline, gateBudgetMs } from "../../src/core/trust/deadline.ts";
import { ElwoodError } from "../../src/index.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import {
  atLaunchPath,
  claudeMcpServerPrompt,
  claudeSettingsEnvPrompt,
} from "../helpers/claude-workspace-trust-screen.ts";
import { resetFakes } from "./helpers.ts";
import { probeEnd, probeShown, refused, reopenedDialogs } from "./probe-trust-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetFakes();
});

const remedy =
  /; listing models does not answer that prompt\. List models from a folder Claude already trusts, with no trust prompts left to answer\.$/;

test.each([
  [
    "a load row naming MCP servers",
    capturedFrame("claude-2.1.332/trust/workspace-mcp-120"),
    "workspace_mcp_servers",
    /^Claude's workspace trust prompt says this folder declares MCP servers/,
    "Trusting this folder loads .mcp.json here or above (MCP servers).",
  ],
  [
    "a load row naming settings files alone",
    capturedFrame("claude-2.1.332/trust/workspace-settings-120"),
    "workspace_settings",
    /^Claude's workspace trust prompt says this folder has project settings, which can enable plugins that run commands/,
    "Trusting this folder loads .claude/settings.json.",
  ],
  [
    "a pre-approved tool permission",
    capturedFrame("claude-2.1.332/trust/workspace-permissions-one-120"),
    "workspace_settings",
    /^Claude's workspace trust prompt says this folder has project settings/,
    "⚠ This folder pre-approves 1 tool permission in .claude/settings.json: Bash(ls:*)",
  ],
] as const)("C-E2E-29 C-CLAUDE-29 the probe refuses %s and a later session lists its disclosure", async (_, frame, category, reason, text) => {
  const shown = await probeShown("2.1.332", (cwd) => atLaunchPath(frame, cwd));
  const end = await probeEnd(shown);
  expect(end).toEqual(refused(reason, category));
  expect(end.error).toBeInstanceOf(ElwoodError);
  expect(end.error).toMatchObject({ message: expect.stringMatching(remedy) });
  const { dialogs, writes } = await reopenedDialogs(shown);
  expect(writes).toEqual([]);
  expect(dialogs).toMatchObject([
    {
      label: "workspace_trust",
      targetPath: shown.cwd,
      disclosesHooks: false,
      text: expect.stringContaining(text),
    },
  ]);
});

test.each([
  [
    "a load row naming settings that run commands and MCP servers",
    capturedFrame("claude-2.1.332/trust/workspace-hooks-mcp-120"),
    "workspace_hooks",
    /^Claude's workspace trust prompt says this folder has hooks/,
  ],
  [
    "Claude's MCP server prompt",
    claudeMcpServerPrompt,
    "workspace_mcp_servers",
    /^Claude asks to use an MCP server this folder declares/,
  ],
  [
    "Claude's plugin prompt",
    "Do you trust the plugin?\n1. Yes, trust it\n2. No",
    "workspace_plugins",
    /^Claude asks to trust a plugin/,
  ],
  [
    "Claude's skill prompt",
    "Load this skill?\n1. Yes, load this skill\n2. No",
    "workspace_skills",
    /^Claude asks to load a skill/,
  ],
] as const)("C-CLAUDE-29 the probe refuses %s", async (_, frame, category, reason) => {
  const end = await probeEnd(await probeShown("2.1.332", (cwd) => atLaunchPath(frame, cwd)));
  expect(end).toEqual(refused(reason, category));
  expect(end.error).toMatchObject({ message: expect.stringMatching(remedy) });
});

test.each([
  ["an environment variable", claudeSettingsEnvPrompt],
  [
    "an additional directory after a permission rule",
    capturedFrame("claude-2.1.332/trust/workspace-permissions-dirs-120"),
  ],
])("C-E2E-29 C-CLAUDE-29 the probe refuses the unverified warning for %s when its budget runs out", async (_, frame) => {
  const observe = vi.fn();
  const policy = probeTrust.probeTrustPolicy;
  vi.spyOn(probeTrust, "probeTrustPolicy").mockImplementation((options) =>
    policy({
      ...options,
      onRefused(reason) {
        observe(reason);
        // The refusal ends the timing assertion. Teardown can now use its normal timers.
        vi.useRealTimers();
        options.onRefused(reason);
      },
    }),
  );
  const startGate = vi.spyOn(GateDeadline.prototype, "start");
  const beforeShow = () => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const shown = await probeShown("2.1.332", (cwd) => atLaunchPath(frame, cwd), { beforeShow });
  const ending = probeEnd(shown);
  await vi.waitFor(() => expect(startGate).toHaveBeenCalledTimes(1));
  expect(startGate.mock.calls[0]![0]).toBe(gateBudgetMs);
  const [gate] = startGate.mock.contexts;
  if (!(gate instanceof GateDeadline)) throw new Error("Missing workspace trust deadline");
  const remaining = gate.deadlineAtMs - Date.now();
  await vi.advanceTimersByTimeAsync(remaining - 1);
  expect(observe).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(observe).toHaveBeenCalledExactlyOnceWith("workspace_unverified");
  const end = await ending;
  expect(end.error).toBeInstanceOf(ElwoodError);
  expect(end).toEqual(
    refused(/^Elwood cannot verify Claude's workspace trust prompt/, "workspace_unverified"),
  );
  expect(end.error).toMatchObject({ message: expect.stringMatching(remedy) });
});

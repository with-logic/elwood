/**
 * Focused unit coverage for Codex command, preflight, serialization, and validation.
 * Covers PRD §4.4, §7A, §9, and §10.
 */

import { afterEach, describe, expect, test } from "vitest";
import { buildCodexShellCommand } from "../../src/codex/command.ts";
import { serializeCodexHookResult } from "../../src/codex/hooks/serialize.ts";
import { minimumCodexVersion, preflightCodex } from "../../src/codex/preflight.ts";
import { ElwoodError } from "../../src/core/errors.ts";
import {
  type CommandResult,
  resetRuntimeSeamsForTests,
  setCommandRunnerForTests,
  setPlatformForTests,
} from "../../src/runtime/seams.ts";
import { resetPreflightCacheForTests } from "../../src/runtime/update/once.ts";
import { createSessionRecord } from "../../src/state/store.ts";
import { tempDirForUnit } from "./helpers.ts";

afterEach(() => resetRuntimeSeamsForTests());

describe("Codex core helpers", () => {
  test("C-CODEX-03 command construction reflects launch policy", () => {
    const cwd = tempDirForUnit();
    const record = createSessionRecord({ cwd, id: "s1", adapter: "codex" });
    const bridgeScriptPath = `${cwd}/.elwood/sessions/s1/hook-bridge.mjs`;
    const command = buildCodexShellCommand(
      { ...record, codex: { resumeId: "codex-1" } },
      bridgeScriptPath,
      {
        cwd,
        model: "gpt-5.3-codex",
        reasoningEffort: "xhigh",
        profile: "work",
        sandbox: "workspace-write",
        approvalPolicy: "never",
        configOverrides: ['model="gpt-5.3-codex"'],
      },
    );
    expect(command).toContain("--model 'gpt-5.3-codex'");
    expect(command).toContain("--profile 'work'");
    expect(command).toContain("--sandbox 'workspace-write'");
    expect(command).toContain("--ask-for-approval 'never'");
    expect(command).toContain(`--cd '${record.cwd}'`);
    expect(command).toContain("-c 'model=\"gpt-5.3-codex\"'");
    // C-CODEX-21: forwarded as a `-c model_reasoning_effort` override, AFTER caller
    // configOverrides (so it wins a duplicate) but BEFORE the reserved hook keys.
    expect(command).toContain("-c 'model_reasoning_effort=\"xhigh\"'");
    expect(command.indexOf("model_reasoning_effort")).toBeGreaterThan(
      command.indexOf("-c 'model=\"gpt-5.3-codex\"'"),
    );
    expect(command.lastIndexOf("features.hooks=true")).toBeGreaterThan(
      command.indexOf("model_reasoning_effort"),
    );
    expect(command.lastIndexOf("features.hooks=true")).toBeGreaterThan(command.indexOf("model="));
    expect(command).toContain("resume");
    expect(command).toContain("command=\"'");
  });

  test("C-CODEX-06 uses the advertised hook-trust flag or the legacy override", () => {
    const cwd = tempDirForUnit();
    const record = createSessionRecord({ cwd, id: "s1", adapter: "codex" });
    const launch = (supportsHookTrustBypass: boolean, configOverrides: string[] = []) =>
      buildCodexShellCommand(
        record,
        `${cwd}/bridge.mjs`,
        { cwd, configOverrides },
        {
          supportsHookTrustBypass,
        },
      );

    const modern = launch(true);
    expect(modern).toContain("--dangerously-bypass-hook-trust");
    expect(modern).not.toContain("hookTrust");

    const callerTrust = 'hookTrust="ask"';
    const legacy = launch(false, [callerTrust]);
    expect(legacy).toContain(`-c '${callerTrust}'`);
    expect(legacy).not.toContain("--dangerously-bypass-hook-trust");
    expect(legacy).toMatch(/-c 'features\.hooks=true' -c 'hookTrust="trust-all"'$/);
  });

  test("§7A the CLI-side hook timeout carries 5 s of slack past Elwood's fail-open deadline", () => {
    // Codex starts its clock at hook spawn, before Elwood's own timer starts: an
    // identical value would let Codex kill the hook just before the fail-open
    // no-decision response arrives, so the CLI gets ceil(hookTimeoutMs / 1000) + 5.
    const cwd = tempDirForUnit();
    const record = createSessionRecord({ cwd, id: "s2", adapter: "codex" });
    const script = `${cwd}/hook-bridge.mjs`;
    expect(buildCodexShellCommand(record, script, { cwd })).toContain("timeout=30}"); // 25 s default
    expect(buildCodexShellCommand(record, script, { cwd, hookTimeoutMs: 1_500 })).toContain(
      "timeout=7}",
    );
  });

  test("C-CODEX-04 version parsing and strict failure paths are typed", async () => {
    // Each fresh `--version` output must be re-read, so clear the per-process
    // version cache whenever the fake runner changes output.
    const setVersion = (result: CommandResult) => {
      resetPreflightCacheForTests();
      setCommandRunnerForTests(() => result);
    };
    expect(minimumCodexVersion).toBe("0.124.0");
    setPlatformForTests("linux");
    await expect(preflightCodex(false)).rejects.toThrow(ElwoodError);
    setPlatformForTests("darwin");
    setVersion({ status: 1, stdout: "", stderr: "boom" });
    await expect(preflightCodex(false)).rejects.toThrow(ElwoodError);
    setVersion({
      status: null,
      stdout: "",
      stderr: "terminated",
      error: { code: "SIGTERM", message: "terminated" },
    });
    // C-PERF-03: the underlying cause/errno is preserved in details.
    await expect(preflightCodex(false)).rejects.toMatchObject({
      code: "codex_start_failed",
      details: { stderr: "terminated", cause: "terminated", errno: "SIGTERM" },
    });
    // An error without a code carries the cause but no synthetic errno.
    setVersion({ status: null, stdout: "", stderr: "gone", error: { message: "spawn died" } });
    await expect(preflightCodex(false)).rejects.toMatchObject({
      code: "codex_start_failed",
      details: { stderr: "gone", cause: "spawn died" },
    });
    setVersion({ status: 0, stdout: "unparseable", stderr: "" });
    // Non-strict unparseable version resolves with a warning (does not throw).
    await expect(preflightCodex(false)).resolves.toMatchObject({ code: "version_unparseable" });
    await expect(preflightCodex(true)).rejects.toThrow(ElwoodError);
    setVersion({ status: 0, stdout: `codex-cli ${minimumCodexVersion}\n`, stderr: "" });
    await expect(preflightCodex(true)).resolves.toBeUndefined();
    setVersion({ status: 0, stdout: "0.1.0", stderr: "" });
    await expect(preflightCodex(false)).rejects.toThrow(ElwoodError);
  });

  test("C-HRESP-10 serializes Codex hook response variants", () => {
    expect(
      serializeCodexHookResult("Stop", { continue: false, stopReason: "run tests" }).stdout,
    ).toContain("continue");
    expect(
      serializeCodexHookResult("PreToolUse", {
        permissionDecision: "allow",
        updatedInput: { command: "echo ok" },
      }).stdout,
    ).toContain("updatedInput");
    expect(
      serializeCodexHookResult("Stop", {
        decision: "block",
        reason: "again",
        additionalContext: "ctx",
      }).stdout,
    ).toContain("again");
    expect(
      JSON.parse(serializeCodexHookResult("PermissionRequest", { behavior: "allow" }).stdout)
        .hookSpecificOutput.decision.behavior,
    ).toBe("allow");
  });
});

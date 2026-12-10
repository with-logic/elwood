/**
 * The `agent_version_unverified` warning of a launch's preflight (PRD §9.2, §5.7, C-LIFE-15):
 * it follows the preflight's own warning when the installed CLI is newer than its newest
 * verified version, and is absent at or below it and for an unparseable version.
 */
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { preflightClaudeLaunch } from "../../src/claude/preflight.ts";
import { preflightCodexLaunch } from "../../src/codex/preflight.ts";
import {
  launchWarnings,
  newestVerifiedVersions,
  resetNewestVerifiedVersionsForTests,
  setNewestVerifiedVersionForTests,
  unparseableVersionWarning,
} from "../../src/core/warnings/version.ts";
import {
  resetRuntimeSeamsForTests,
  setCommandRunnerForTests,
  setPlatformForTests,
} from "../../src/runtime/seams.ts";
import {
  resetAutoupdateForTests,
  resetPreflightCacheForTests,
  setUpdateCoordinatorForTests,
} from "../../src/runtime/update/once.ts";
import { tempDir } from "../helpers/tmp.ts";

const unverified = (agent: "claude" | "codex", installedVersion: string, newest: string) => ({
  agent,
  source: "lifecycle",
  code: "agent_version_unverified",
  severity: "warning",
  message: `${agent === "claude" ? "Claude Code" : "Codex CLI"} ${installedVersion} is newer than ${newest}, the newest version Elwood was verified on.`,
  installedVersion,
  newestVerifiedVersion: newest,
  raw: installedVersion,
});

describe("C-LIFE-15 launchWarnings", () => {
  afterEach(resetNewestVerifiedVersionsForTests);

  test("adds the warning only for a version newer than the newest verified one", () => {
    const own = unparseableVersionWarning("codex", "x");
    expect(launchWarnings("codex", own, newestVerifiedVersions.codex)).toEqual([own]);
    expect(launchWarnings("codex", undefined, "0.124.0")).toEqual([]);
    expect(launchWarnings("codex", own, null)).toEqual([own]);
    expect(launchWarnings("claude", undefined, "99.0.0")).toEqual([
      unverified("claude", "99.0.0", newestVerifiedVersions.claude),
    ]);
  });

  test("a test can set the newest verified version, and resetting restores it", () => {
    setNewestVerifiedVersionForTests("codex", "0.100.0");
    expect(launchWarnings("codex", undefined, "0.124.0")).toEqual([
      unverified("codex", "0.124.0", "0.100.0"),
    ]);
    expect(launchWarnings("claude", undefined, newestVerifiedVersions.claude)).toEqual([]);
    resetNewestVerifiedVersionsForTests();
    expect(launchWarnings("codex", undefined, "0.124.0")).toEqual([]);
  });

  test("names each CLI in its unparseable-version warning", () => {
    expect(unparseableVersionWarning("claude", "nightly").message).toBe(
      "Could not parse Claude Code version; compatibility was not verified.",
    );
    expect(unparseableVersionWarning("codex", "nightly").message).toBe(
      "Could not parse Codex CLI version; compatibility was not verified.",
    );
  });
});

describe("C-LIFE-15 a launch's preflight", () => {
  beforeEach(() => {
    setPlatformForTests("darwin");
    resetAutoupdateForTests();
    setUpdateCoordinatorForTests((_adapter, update) => update());
    resetPreflightCacheForTests();
  });
  afterEach(() => {
    resetRuntimeSeamsForTests();
    resetNewestVerifiedVersionsForTests();
  });

  /** A runner whose `--version` prints `version` and whose update command fails. */
  const failedUpdateAt = (version: string) =>
    setCommandRunnerForTests((_command, args) =>
      / update/.test(args.join(" "))
        ? { status: 1, stdout: "", stderr: "network error" }
        : { status: 0, stdout: version, stderr: "" },
    );

  test("warns after a failed update about an unverified Claude, from one version read", async () => {
    const reads: string[] = [];
    setCommandRunnerForTests((_command, args) => {
      const line = args.join(" ");
      if (line.includes("--version")) reads.push(line);
      return line.includes("claude update")
        ? { status: 1, stdout: "", stderr: "network error" }
        : { status: 0, stdout: "2.1.999 (Claude Code)", stderr: "" };
    });
    const warnings = await preflightClaudeLaunch(false, true, { cwd: tempDir() });
    expect(warnings.map(({ code }) => code)).toEqual([
      "agent_update_failed",
      "agent_version_unverified",
    ]);
    expect(warnings[1]).toEqual(unverified("claude", "2.1.999", newestVerifiedVersions.claude));
    // One read before the update and one after: the warning reuses the second.
    expect(reads).toHaveLength(2);
  });

  test("gives Codex's launch the version it read, null when unparseable", async () => {
    failedUpdateAt("codex-cli 0.999.0");
    const launch = await preflightCodexLaunch(false, true, { cwd: tempDir() });
    expect(launch.version).toBe("0.999.0");
    expect(launch.warning?.code).toBe("agent_update_failed");
    resetPreflightCacheForTests();
    failedUpdateAt("codex nightly");
    const unparseable = await preflightCodexLaunch(false, false, { cwd: tempDir() });
    expect(unparseable).toMatchObject({ version: null, warning: { code: "version_unparseable" } });
  });

  test("an unparseable Claude version warns about that alone", async () => {
    setCommandRunnerForTests(() => ({ status: 0, stdout: "nightly", stderr: "" }));
    const warnings = await preflightClaudeLaunch(false, false, { cwd: tempDir() });
    expect(warnings.map(({ code }) => code)).toEqual(["version_unparseable"]);
  });
});

/**
 * A launch's preflight adds `agent_version_newer_than_verified` for the version its gate read
 * after any update step, from that one read (PRD §9.2, §5.7, C-LIFE-15).
 */
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { preflightClaudeLaunch } from "../../src/claude/preflight.ts";
import { preflightCodexLaunch } from "../../src/codex/preflight.ts";
import {
  newestVerifiedVersions,
  resetNewestVerifiedVersionsForTests,
} from "../../src/core/warnings/version.ts";
import {
  resetRuntimeSeamsForTests,
  setCommandRunnerForTests,
  setPlatformForTests,
} from "../../src/runtime/seams.ts";
import {
  invalidateVersionRead,
  resetAutoupdateForTests,
  resetPreflightCacheForTests,
  setUpdateCoordinatorForTests,
} from "../../src/runtime/update/once.ts";
import { newerThanVerified } from "../helpers/newer-than-verified.ts";
import { tempDir } from "../helpers/tmp.ts";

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
    const warnings = await preflightClaudeLaunch({
      strictVersionCheck: false,
      autoupdate: true,
      directory: { cwd: tempDir() },
    });
    expect(warnings.map(({ code }) => code)).toEqual([
      "agent_update_failed",
      "agent_version_newer_than_verified",
    ]);
    expect(warnings[1]).toEqual(
      newerThanVerified("claude", "2.1.999", newestVerifiedVersions.claude),
    );
    // One read before the update and one after: the warning reuses the second.
    expect(reads).toHaveLength(2);
  });

  test("warns after a failed update about an unverified Codex; an unparseable one alone", async () => {
    failedUpdateAt("codex-cli 0.999.0");
    const launch = await preflightCodexLaunch({
      strictVersionCheck: false,
      autoupdate: true,
      directory: { cwd: tempDir() },
    });
    expect(launch.warnings.map(({ code }) => code)).toEqual([
      "agent_update_failed",
      "agent_version_newer_than_verified",
    ]);
    expect(launch.warnings[1]).toEqual(
      newerThanVerified("codex", "0.999.0", newestVerifiedVersions.codex),
    );
    resetPreflightCacheForTests();
    failedUpdateAt("codex nightly");
    const unparseable = await preflightCodexLaunch({
      strictVersionCheck: false,
      autoupdate: false,
      directory: { cwd: tempDir() },
    });
    expect(unparseable.warnings.map(({ code }) => code)).toEqual(["version_unparseable"]);
  });

  /** A runner whose `--version` prints `before` until its update command succeeds, then `after`. */
  const updatedFrom = (before: string, after: string) => {
    let updated = false;
    setCommandRunnerForTests((_command, args) => {
      if (/ update/.test(args.join(" "))) updated = true;
      return { status: 0, stdout: updated ? after : before, stderr: "" };
    });
  };

  test.each([
    ["claude", "2.1.300 (Claude Code)", "2.1.999 (Claude Code)", "2.1.999"],
    ["codex", "codex-cli 0.150.0", "codex-cli 0.999.0", "0.999.0"],
  ] as const)("names %s's version after a successful update, not before it", async (agent, before, after, installed) => {
    updatedFrom(before, after);
    const launch =
      agent === "claude"
        ? await preflightClaudeLaunch({
            strictVersionCheck: false,
            autoupdate: true,
            directory: { cwd: tempDir() },
          })
        : (
            await preflightCodexLaunch({
              strictVersionCheck: false,
              autoupdate: true,
              directory: { cwd: tempDir() },
            })
          ).warnings;
    expect(launch).toEqual([newerThanVerified(agent, installed, newestVerifiedVersions[agent])]);
  });

  test.each([
    ["claude", "2.1.999 (Claude Code)", "2.1.999"],
    ["codex", "codex-cli 0.999.0", "0.999.0"],
  ] as const)("%s's warning comes from the gate's own read, with no second --version", async (agent, output, installed) => {
    let reads = 0;
    setCommandRunnerForTests(() => {
      reads += 1;
      const result =
        reads === 1
          ? { status: 0, stdout: output, stderr: "" }
          : { status: 1, stdout: "", stderr: "unexpected second read" };
      // As if another launch's update finished while this read ran: the cache drops it, so any
      // second read would run again, and fail.
      return Promise.resolve().then(() => {
        invalidateVersionRead(agent);
        return result;
      });
    });
    const options = { strictVersionCheck: false, autoupdate: false, directory: { cwd: tempDir() } };
    const warnings =
      agent === "claude"
        ? await preflightClaudeLaunch(options)
        : (await preflightCodexLaunch(options)).warnings;
    expect(warnings).toEqual([newerThanVerified(agent, installed, newestVerifiedVersions[agent])]);
    expect(reads).toBe(1);
  });

  test("an unparseable Claude version warns about that alone", async () => {
    setCommandRunnerForTests(() => ({ status: 0, stdout: "nightly", stderr: "" }));
    const warnings = await preflightClaudeLaunch({
      strictVersionCheck: false,
      autoupdate: false,
      directory: { cwd: tempDir() },
    });
    expect(warnings.map(({ code }) => code)).toEqual(["version_unparseable"]);
  });
});

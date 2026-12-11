/**
 * The `agent_version_newer_than_verified` warning a launch's preflight adds (PRD §9.2, §5.7,
 * C-LIFE-15): after the gate's own warning, when the version the gate read is newer than the
 * CLI's newest verified version; absent at or below it and for an unparseable version.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { buildUpdateWarning } from "../../src/core/warnings/update.ts";
import {
  launchWarnings,
  newestVerifiedVersions,
  resetNewestVerifiedVersionsForTests,
  setNewestVerifiedVersionForTests,
  versionUnparseableWarning,
} from "../../src/core/warnings/version.ts";
import { newerThanVerified } from "../helpers/newer-than-verified.ts";

describe("C-LIFE-15 launchWarnings", () => {
  afterEach(resetNewestVerifiedVersionsForTests);

  test("the published compatibility thresholds match the launch check", () => {
    const lifecycle = readFileSync(new URL("../../prd/09-lifecycle.md", import.meta.url), "utf8");
    expect(lifecycle).toContain(`Claude Code \`${newestVerifiedVersions.claude}\``);
    expect(lifecycle).toContain(`Codex CLI \`${newestVerifiedVersions.codex}\``);
  });

  test("adds the warning only for a version newer than the newest verified one", () => {
    const failed = buildUpdateWarning("codex", "0.124.0", new Error("offline"));
    const verified = newestVerifiedVersions.codex;
    expect(launchWarnings("codex", { warning: failed, version: verified })).toEqual([failed]);
    expect(launchWarnings("codex", { warning: undefined, version: "0.124.0" })).toEqual([]);
    const unparseable = versionUnparseableWarning("codex", "x");
    expect(launchWarnings("codex", { warning: unparseable, version: null })).toEqual([unparseable]);
    expect(launchWarnings("claude", { warning: undefined, version: "99.0.0" })).toEqual([
      newerThanVerified("claude", "99.0.0", newestVerifiedVersions.claude),
    ]);
  });

  test("a test can set the newest verified version, and resetting restores it", () => {
    setNewestVerifiedVersionForTests("codex", "0.100.0");
    const codexGate = { warning: undefined, version: "0.124.0" };
    expect(launchWarnings("codex", codexGate)).toEqual([
      newerThanVerified("codex", "0.124.0", "0.100.0"),
    ]);
    const claudeGate = { warning: undefined, version: newestVerifiedVersions.claude };
    expect(launchWarnings("claude", claudeGate)).toEqual([]);
    resetNewestVerifiedVersionsForTests();
    expect(launchWarnings("codex", codexGate)).toEqual([]);
  });

  test("a gate's warning must name the CLI it checked, and fit the version it read", () => {
    const claude = versionUnparseableWarning("claude", "x");
    // @ts-expect-error A Claude warning cannot be a Codex launch's.
    expect(launchWarnings("codex", { warning: claude, version: null })).toEqual([claude]);
    // @ts-expect-error An unparseable version's warning cannot come with a version.
    expect(launchWarnings("claude", { warning: claude, version: "2.1.1" })).toEqual([claude]);
  });

  test("names each CLI in its unparseable-version warning", () => {
    expect(versionUnparseableWarning("claude", "nightly").message).toBe(
      "Could not parse Claude Code version; compatibility was not verified.",
    );
    expect(versionUnparseableWarning("codex", "nightly").message).toBe(
      "Could not parse Codex CLI version; compatibility was not verified.",
    );
  });
});

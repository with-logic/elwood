/**
 * The version warnings of a launch's preflight (PRD §9.2, §5.7): `version_unparseable`, when the
 * CLI's `--version` output names no version, and `agent_version_unverified` (C-LIFE-15), when the
 * installed CLI is newer than the newest version Elwood was verified on. Neither stops the
 * launch.
 */

import type { ElwoodAgentKind } from "../activity/index.ts";
import { compareVersions } from "../versions.ts";

/** The installed CLI is newer than the newest version Elwood was verified on; once per launch. */
export type AgentVersionUnverifiedWarning = {
  readonly elwoodSessionId: string;
  readonly agent: ElwoodAgentKind;
  readonly source: "lifecycle";
  readonly code: "agent_version_unverified";
  readonly severity: "warning";
  readonly message: string;
  readonly installedVersion: string;
  readonly newestVerifiedVersion: string;
  readonly raw: string;
};

/** The CLI's `--version` output names no version, so compatibility was not checked. */
export type VersionUnparseableWarning = {
  readonly elwoodSessionId: string;
  readonly agent: ElwoodAgentKind;
  readonly source: "lifecycle";
  readonly code: "version_unparseable";
  readonly severity: "warning";
  readonly message: string;
  readonly raw: string;
};

/**
 * The newest release of each CLI on which Elwood's full real-CLI end-to-end suite passed
 * (§9.2). Raise one only after a full suite pass on that release, every file, one at a time.
 *
 * Suite record, 2026-12-10, macOS: Claude Code 2.1.341 and Codex CLI 0.175.0, all 127 files in
 * `tests/e2e/`. The first run covered 126 files: 113 passed and 13 failed. Every failure was
 * fixed (#629, #630, #631, and test fixes in LOG-9077) and its file then passed, as did the
 * 127th file, C-E2E-53. Two limits come with it:
 * - Known gap on Claude 2.1.341: with its experimental Code Mode on
 *   (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`, often set in a shell startup file), Claude starts a
 *   turn by itself when a background command ends, and Elwood does not see that turn start. The
 *   session stays `ready` while the turn runs (docs/cli-behavior.md).
 * - The opt-in proofs pinned to older releases skip on these versions, so native question
 *   dialogs, task origin and the usage-limit notice have no real-CLI proof on them.
 */
export const newestVerifiedVersions = {
  claude: "2.1.341",
  codex: "0.175.0",
} as const satisfies Record<ElwoodAgentKind, string>;

const cliNames = { claude: "Claude Code", codex: "Codex CLI" } as const;
let verifiedForTests: Partial<Record<ElwoodAgentKind, string>> = {};

/** Sets `agent`'s newest verified version for a test (C-E2E-54). */
export function setNewestVerifiedVersionForTests(agent: ElwoodAgentKind, version: string): void {
  verifiedForTests = { ...verifiedForTests, [agent]: version };
}

export function resetNewestVerifiedVersionsForTests(): void {
  verifiedForTests = {};
}

/** The `version_unparseable` warning for `agent`'s `--version` `output`, before its session id. */
export function unparseableVersionWarning(
  agent: ElwoodAgentKind,
  output: string,
): Omit<VersionUnparseableWarning, "elwoodSessionId"> {
  return {
    agent,
    source: "lifecycle",
    code: "version_unparseable",
    severity: "warning",
    message: `Could not parse ${cliNames[agent]} version; compatibility was not verified.`,
    raw: output,
  };
}

/**
 * The launch's preflight warnings, before their session ids: `warning`, the preflight's own,
 * then `agent_version_unverified` when `installedVersion` is newer than `agent`'s newest
 * verified version. An unparseable version (`null`) has its own warning.
 */
export function launchWarnings<W>(
  agent: ElwoodAgentKind,
  warning: W | undefined,
  installedVersion: string | null,
): readonly (W | Omit<AgentVersionUnverifiedWarning, "elwoodSessionId">)[] {
  const own = warning === undefined ? [] : [warning];
  const newestVerifiedVersion = verifiedForTests[agent] ?? newestVerifiedVersions[agent];
  if (installedVersion === null || compareVersions(installedVersion, newestVerifiedVersion) <= 0)
    return own;
  const message = `${cliNames[agent]} ${installedVersion} is newer than ${newestVerifiedVersion}, the newest version Elwood was verified on.`;
  return [
    ...own,
    {
      agent,
      source: "lifecycle",
      code: "agent_version_unverified",
      severity: "warning",
      message,
      installedVersion,
      newestVerifiedVersion,
      raw: installedVersion,
    },
  ];
}

/**
 * The version warnings of a launch's preflight (PRD §9.2, §5.7): `version_unparseable`, when the
 * CLI's `--version` output names no version, and `agent_version_newer_than_verified`
 * (C-LIFE-15), when the installed CLI is newer than the newest version Elwood was verified on.
 * Neither stops the launch. Also the preflight warning types both adapters share.
 */

import type { ProbeDirectory } from "../../runtime/probe/directory-key.ts";
import type { ElwoodAgentKind } from "../activity/index.ts";
import { agentCliName } from "../agent-display-name.ts";
import { compareVersions } from "../versions.ts";
import type { UpdateFailedWarning } from "./update.ts";

/** The installed CLI is newer than the newest version Elwood was verified on; once per launch. */
export type AgentVersionNewerThanVerifiedWarning = {
  readonly elwoodSessionId: string;
  readonly agent: ElwoodAgentKind;
  readonly source: "lifecycle";
  readonly code: "agent_version_newer_than_verified";
  readonly severity: "warning";
  readonly message: string;
  readonly installedVersion: string;
  readonly newestVerifiedVersion: string;
  /** The installed version as parsed, as `installedVersion`; not the whole `--version` output. */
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

/** The one warning a preflight's compatibility gate can return, before its session id. */
export type PreflightWarning =
  | Omit<VersionUnparseableWarning, "elwoodSessionId">
  | UpdateFailedWarning;

/** A launch preflight's options; `directory` is where its probes run, the caller's by default. */
export type LaunchPreflightOptions = {
  readonly strictVersionCheck: boolean;
  readonly autoupdate: boolean;
  readonly directory?: ProbeDirectory | undefined;
};

/** `W`, naming `A`: a gate's warning names the CLI that gate checked. */
type Naming<W, A extends ElwoodAgentKind> = W & { readonly agent: A };

/**
 * What `A`'s compatibility gate found: the version it read after any update step, with a failed
 * update's warning if there was one, or no version it could parse, with that warning.
 */
export type PreflightGate<A extends ElwoodAgentKind> =
  | { readonly version: string; readonly warning: Naming<UpdateFailedWarning, A> | undefined }
  | {
      readonly version: null;
      readonly warning: Naming<Omit<VersionUnparseableWarning, "elwoodSessionId">, A>;
    };

/** A launch's preflight warnings, before their session ids: the gate's, then the version's. */
export type LaunchWarning =
  | PreflightWarning
  | Omit<AgentVersionNewerThanVerifiedWarning, "elwoodSessionId">;

/**
 * The newest release of each CLI on which Elwood's full real-CLI end-to-end suite passed
 * (§9.2). Raise one only after a full suite pass on that release, every file, one at a time.
 *
 * Suite record, 2026-12-10, macOS: Claude Code 2.1.341 and Codex CLI 0.175.0, all 127 files in
 * `tests/e2e/`, each run on its own. The first run covered 126 files: 113 passed and 13 failed.
 * Each failure was fixed and its file then passed, as did the 127th file. The Claude files ran
 * with Claude's experimental Code Mode on, as the machine's shell set it, except
 * `guidance-queued-turn-claude`, which turns it off. Two limits come with it:
 * - Known gap on Claude 2.1.341: with Code Mode on (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`, often
 *   set in a shell startup file), Claude starts a turn by itself when a background command ends,
 *   and Elwood does not see that turn start. The session stays `ready` while the turn runs
 *   (docs/cli-behavior.md).
 * - The opt-in proofs pinned to older releases skip on these versions, so those runs did not verify grouped and
 *   checkbox questions, task origin or the usage-limit notice. A later focused test verified
 *   Claude’s compact single-choice picker on 2.1.341 and 2.1.345.
 */
export const newestVerifiedVersions = {
  claude: "2.1.341",
  codex: "0.175.0",
} as const satisfies Record<ElwoodAgentKind, string>;

let verifiedForTests: Partial<Record<ElwoodAgentKind, string>> = {};

/** Sets `agent`'s newest verified version for a test (C-E2E-54). */
export function setNewestVerifiedVersionForTests(agent: ElwoodAgentKind, version: string): void {
  verifiedForTests = { ...verifiedForTests, [agent]: version };
}

export function resetNewestVerifiedVersionsForTests(): void {
  verifiedForTests = {};
}

/** The `version_unparseable` warning for `agent`'s `--version` `output`, before its session id. */
export function versionUnparseableWarning<A extends ElwoodAgentKind>(
  agent: A,
  output: string,
): Naming<Omit<VersionUnparseableWarning, "elwoodSessionId">, A> {
  return {
    agent,
    source: "lifecycle",
    code: "version_unparseable",
    severity: "warning",
    message: `Could not parse ${agentCliName(agent)} version; compatibility was not verified.`,
    raw: output,
  };
}

/**
 * The launch's preflight warnings, before their session ids: the `gate`'s own warning, then
 * `agent_version_newer_than_verified` when the version the gate read after any update step is
 * newer than `agent`'s newest verified version. An unparseable version has its own warning.
 */
export function launchWarnings<A extends ElwoodAgentKind>(
  agent: A,
  gate: PreflightGate<NoInfer<A>>,
): readonly LaunchWarning[] {
  const own = gate.warning === undefined ? [] : [gate.warning];
  const installedVersion = gate.version;
  const newestVerifiedVersion = verifiedForTests[agent] ?? newestVerifiedVersions[agent];
  if (installedVersion === null || compareVersions(installedVersion, newestVerifiedVersion) <= 0)
    return own;
  const message = `${agentCliName(agent)} ${installedVersion} is newer than ${newestVerifiedVersion}, the newest version Elwood was verified on.`;
  return [
    ...own,
    {
      agent,
      source: "lifecycle",
      code: "agent_version_newer_than_verified",
      severity: "warning",
      message,
      installedVersion,
      newestVerifiedVersion,
      raw: installedVersion,
    },
  ];
}

// `LaunchWarning` is a union, so re-attaching `elwoodSessionId` goes arm by arm to rebuild each
// `ElwoodWarningEvent` member.
type WithSessionId<W> = W extends unknown ? W & { readonly elwoodSessionId: string } : never;

/** A launch's preflight warning as one of its session's warning events. */
export type LaunchWarningEvent = WithSessionId<LaunchWarning>;

/** The launch's preflight warnings as this session's warning events. */
export function preflightEvents(
  elwoodSessionId: string,
  warnings: readonly LaunchWarning[],
): LaunchWarningEvent[] {
  return warnings.map((warning) => ({ elwoodSessionId, ...warning }));
}

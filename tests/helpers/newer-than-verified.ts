/** The expected `agent_version_newer_than_verified` warning, for its tests (C-LIFE-15). */
import type { ElwoodAgentKind } from "../../src/core/activity/index.ts";
import { agentCliName } from "../../src/core/agent-display-name.ts";
import type { AgentVersionNewerThanVerifiedWarning } from "../../src/core/warnings/version.ts";

/** The warning for `agent` at `installedVersion` against `newest`, before its session id. */
export const newerThanVerified = (
  agent: ElwoodAgentKind,
  installedVersion: string,
  newest: string,
) =>
  ({
    agent,
    source: "lifecycle",
    code: "agent_version_newer_than_verified",
    severity: "warning",
    message: `${agentCliName(agent)} ${installedVersion} is newer than ${newest}, the newest version Elwood was verified on.`,
    installedVersion,
    newestVerifiedVersion: newest,
    raw: installedVersion,
  }) satisfies Omit<AgentVersionNewerThanVerifiedWarning, "elwoodSessionId">;

/** The expected `agent_version_newer_than_verified` warning, for its tests (C-LIFE-15). */
import type { AgentVersionNewerThanVerifiedWarning } from "../../src/core/warnings/version.ts";

/** The warning for `agent` at `installedVersion` against `newest`, before its session id. */
export const newerThanVerified = (
  agent: "claude" | "codex",
  installedVersion: string,
  newest: string,
) =>
  ({
    agent,
    source: "lifecycle",
    code: "agent_version_newer_than_verified",
    severity: "warning",
    message: `${agent === "claude" ? "Claude Code" : "Codex CLI"} ${installedVersion} is newer than ${newest}, the newest version Elwood was verified on.`,
    installedVersion,
    newestVerifiedVersion: newest,
    raw: installedVersion,
  }) satisfies Omit<AgentVersionNewerThanVerifiedWarning, "elwoodSessionId">;

/**
 * Each agent's name in user-facing messages, diagnostics and progress lines (PRD §5.7): one map
 * keyed by `ElwoodAgentKind`, so a new agent kind compiles only once it is named here.
 */
import type { ElwoodAgentKind } from "./activity/index.ts";

const agentDisplayNames = {
  claude: "Claude",
  codex: "Codex",
} as const satisfies Record<ElwoodAgentKind, string>;

export type AgentDisplayName = (typeof agentDisplayNames)[ElwoodAgentKind];

/** `agent`'s name as a person reads it. */
export function agentDisplayName(agent: ElwoodAgentKind): AgentDisplayName {
  return agentDisplayNames[agent];
}

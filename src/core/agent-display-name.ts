/**
 * Each agent's names in user-facing messages, diagnostics and progress lines (PRD §5.7): its
 * short name and its CLI's product name, keyed by `ElwoodAgentKind`, so a new agent kind compiles
 * only once it is named here.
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

const agentCliNames = {
  claude: "Claude Code",
  codex: "Codex CLI",
} as const satisfies Record<ElwoodAgentKind, string>;

/** The product name of `agent`'s CLI, as its version warnings name it (§9.2). */
export function agentCliName(agent: ElwoodAgentKind): (typeof agentCliNames)[ElwoodAgentKind] {
  return agentCliNames[agent];
}

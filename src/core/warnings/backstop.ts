/** The content-free `initial_ready_backstop` warning (PRD §5.3, §5.7, C-API-75, C-API-76). */
import type { ElwoodAgentKind } from "../activity/index.ts";
import { agentDisplayName } from "../agent-display-name.ts";
import type { InitialReadyBackstopWarning } from "./lifecycle.ts";

export function initialReadyBackstopWarning(
  elwoodSessionId: string,
  agent: ElwoodAgentKind,
  backstopMs: number,
): InitialReadyBackstopWarning {
  return {
    elwoodSessionId,
    agent,
    source: "lifecycle",
    code: "initial_ready_backstop",
    severity: "warning",
    message: `No configured ${agentDisplayName(agent)} composer was recognized within ${backstopMs / 1_000} seconds of the first frame. Held input waits for a recognized composer. Raw keys remain available.`,
    raw: "initial_ready_backstop",
  };
}

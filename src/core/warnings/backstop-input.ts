/**
 * The content-free diagnostic for input the initial-readiness backstop's release sent that the
 * agent's hooks did not confirm in time: neither a `UserPromptSubmit` echoing it nor a `Stop`
 * (PRD §5.3, §5.7, C-API-77).
 */
import type { ElwoodAgentKind } from "../activity/index.ts";
import { agentDisplayName } from "../agent-display-name.ts";

/**
 * How long after a released paste's first Enter its confirmation may take: about six times the
 * 5.15 s Codex 0.174.0 took to fire its lazy first hooks after a send at the backstop
 * (docs/cli-behavior.md).
 */
export const backstopInputConfirmMs = 30_000;

export type BackstopInputUnconfirmedWarning = {
  readonly elwoodSessionId: string;
  readonly agent: ElwoodAgentKind;
  readonly source: "lifecycle";
  readonly code: "backstop_input_unconfirmed";
  readonly severity: "warning";
  readonly message: string;
  readonly raw: "backstop_input_unconfirmed";
};

export function backstopInputUnconfirmedWarning(
  elwoodSessionId: string,
  agent: ElwoodAgentKind,
): BackstopInputUnconfirmedWarning {
  const name = agentDisplayName(agent);
  return Object.freeze({
    elwoodSessionId,
    agent,
    source: "lifecycle",
    code: "backstop_input_unconfirmed",
    severity: "warning",
    message: `Elwood sent input at the readiness backstop, but neither ${name}'s UserPromptSubmit hook nor a Stop confirmed it within ${backstopInputConfirmMs / 1_000} seconds, so ${name} may not have received it. Elwood does not resend it: check the screen, and send it again if it was lost.`,
    raw: "backstop_input_unconfirmed",
  });
}

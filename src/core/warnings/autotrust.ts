/**
 * Content-free diagnostics for failed trust checks (PRD §5.4, §5.7, C-TRUST-02, C-ATTN-15).
 */

import type { ElwoodAgentKind } from "../activity/index.ts";
import { agentDisplayName } from "../agent-display-name.ts";
import type { TrustPromptId } from "../trust/prompts.ts";
import type { ReportUnverifiedTrust, UnverifiedTrustCheck } from "../trust/types.ts";

type WarningFields = {
  readonly elwoodSessionId: string;
  readonly source: "lifecycle";
  readonly code: "autotrust_unverified";
  readonly severity: "warning";
  readonly message: string;
  readonly raw: "autotrust_unverified";
};

export type AutotrustUnverifiedWarning = WarningFields &
  (
    | { readonly agent: "codex"; readonly check?: never; readonly label?: never }
    | {
        readonly agent: ElwoodAgentKind;
        readonly check: UnverifiedTrustCheck;
        readonly label: TrustPromptId;
      }
  );

export function reportUnverifiedTrust(
  elwoodSessionId: string,
  warnings: { emitWarnings(warnings: readonly AutotrustUnverifiedWarning[]): void },
): ReportUnverifiedTrust {
  return ({ agent, id }, check) => {
    const missing =
      check === "trust_prompt_wording" ? "the prompt wording" : "an affirmative option";
    warnings.emitWarnings([
      Object.freeze({
        elwoodSessionId,
        agent,
        code: "autotrust_unverified",
        check,
        label: id,
        source: "lifecycle",
        severity: "warning",
        message: `Elwood could not verify ${missing} for ${agentDisplayName(agent)}'s ${id} prompt before the trust deadline. The prompt is held for a person.`,
        raw: "autotrust_unverified",
      }),
    ]);
  };
}

export function autotrustUnverifiedWarning(elwoodSessionId: string): AutotrustUnverifiedWarning {
  return Object.freeze({
    elwoodSessionId,
    agent: "codex",
    source: "lifecycle",
    code: "autotrust_unverified",
    severity: "warning",
    message:
      "Codex asked to trust a folder, but Elwood could not verify this session's launch folder, so autotrust did not answer. The session is blocked until someone answers the prompt in its terminal.",
    raw: "autotrust_unverified",
  });
}

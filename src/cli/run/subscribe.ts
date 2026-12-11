/**
 * Session event wiring shared by the headless run and model-listing executors:
 * blocked-prompt classification, Codex update-prompt attention, status, warnings,
 * premature exit, and optional raw-frame mirroring.
 * Implements PRD §12A.2/§12A.10 and C-CLI-05/C-CLI-09/C-CLI-26.
 */

import { claudeAutoModeOfferRuleId } from "../../claude/auto-mode/offer.ts";
import { codexStartupExitError } from "../../codex/session/startup-exit.ts";
import { onSessionActivity } from "../../core/activity/session-observation.ts";
import {
  blockingTrustSpecs,
  type TrustPromptSpec,
  trustPromptAllowlist,
} from "../../core/trust/prompts.ts";
import type { ElwoodSessionStatus } from "../../core/types.ts";
import type { ElwoodWarningEvent } from "../../core/warnings/index.ts";
import type { HeadedDisplay } from "../head/display.ts";
import type { CliLifecycle } from "../lifecycle/index.ts";
import type { CliSessionFacade } from "../session/index.ts";
import type { EffectiveRunRequest } from "../types.ts";
import type { CodexUpdateAttentionGuard } from "../update-attention.ts";

export type RunEventObserver = {
  readonly status: (status: ElwoodSessionStatus) => void;
  readonly warning: (event: ElwoodWarningEvent) => void;
  /** True once setup is done and the run has moved on to its own prompt's turn. */
  readonly promptPhaseStarted: () => boolean;
};

export function subscribeRunEvents(
  request: EffectiveRunRequest,
  session: CliSessionFacade,
  lifecycle: CliLifecycle,
  observer: RunEventObserver,
  head: HeadedDisplay | undefined,
  updateAttention: CodexUpdateAttentionGuard | undefined,
): readonly (() => void)[] {
  let promptSawRunning = false;
  let promptReachedReadyAfterRunning = false;
  const common = [
    onSessionActivity(session, (event) => {
      if (event.kind === "attention" && event.label === "codex-update-prompt") {
        if (updateAttention === undefined) lifecycle.block(event.label);
        else updateAttention.attention(event.promptGeneration);
      } else if (
        event.kind === "attention" &&
        attentionNeedsHuman(request, event.label) &&
        // Claude mounts its auto-mode setup offer only when a query ends (C-ATTN-09). Once the
        // prompt's session has gone from `running` to `ready`, by its Stop or by a cleared
        // dialog, an offer comes from the end of the prompt's own turn and does not fail the run.
        !(promptReachedReadyAfterRunning && event.label === claudeAutoModeOfferRuleId)
      ) {
        lifecycle.block(event.label);
      }
      if (event.kind === "startup_prompt" && event.label === "update") {
        updateAttention?.succeeded();
      }
    }),
    session.on("status", ({ status }) => {
      if (observer.promptPhaseStarted()) {
        if (status === "running") promptSawRunning = true;
        else if (status === "ready" && promptSawRunning) promptReachedReadyAfterRunning = true;
      }
      updateAttention?.status(status);
      observer.status(status);
    }),
    session.on("warning", (event) => {
      if (
        event.code === "startup_prompt_write_failed" &&
        event.agent === "codex" &&
        event.label === "update"
      ) {
        updateAttention?.writeFailed();
      }
      observer.warning(event);
    }),
    session.on("terminal:exit", () =>
      lifecycle.agentExited(codexStartupExitError(session.session)?.message),
    ),
  ];
  return head === undefined
    ? common
    : [...common, session.on("terminal:data", ({ data }) => head.write(data))];
}

function attentionNeedsHuman(request: EffectiveRunRequest, label: string): boolean {
  const matches = (prompt: TrustPromptSpec) =>
    prompt.agent === request.agent && prompt.id === label;
  return (
    !trustPromptAllowlist.some(matches) ||
    blockingTrustSpecs(request.agent, request.trust).some(matches)
  );
}

/** Bind prompt confirmation to Codex hooks and fresh rendered edges (PRD §5.3, §5.7). */
import type { TurnStateWatcher } from "../../core/turn-state.ts";
import type { ElwoodWarningEvent } from "../../core/types.ts";
import { AgentSessionBase } from "../../runtime/session/base.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import { captureRenderProgress } from "../../terminal/cursor.ts";
import type { CodexHookEventFor } from "../hooks/index.ts";
import { CodexInputConfirmation } from "./input-confirmation.ts";

export abstract class CodexPromptSession extends AgentSessionBase {
  abstract override emitWarnings(warnings: readonly ElwoodWarningEvent[]): void;
  protected abstract readonly renderedTurn: TurnStateWatcher;
  readonly inputConfirmation = new CodexInputConfirmation(this);

  abstract readonly rootNativeSessionId: () => string | undefined;

  readonly acceptsRolloutSession = (nativeSessionId: string): boolean => {
    const root = this.rootNativeSessionId();
    return !root || root === nativeSessionId;
  };

  observePromptSubmit(event: CodexHookEventFor<"UserPromptSubmit">): void {
    if (this.acceptsRolloutSession(event.session_id))
      this.inputConfirmation.observeSubmit(event.turn_id, event.prompt);
  }

  observeVerifiedRootStart(turnId: string): void {
    this.renderedTurn.verifiedRootStarted(turnId, captureRenderProgress(this.terminal, "pty"));
    this.inputConfirmation.observeVerifiedRootStart(turnId);
  }

  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible = false,
    cause?: string,
  ): StatusDecision {
    const confirmation = this.inputConfirmation;
    if (kind === "rendered_turn_started") confirmation.observeWorking();
    const cleared = kind === "blocking_prompt_cleared" && this.status === "blocked";
    // Startup can clear a gate onto a boot spinner before the first prompt is writable.
    if (cleared && workingVisible && this.everReady) confirmation.observeWorking();
    const ended =
      kind === "rendered_turn_ended" || kind === "hook_turn_ended" || kind === "rollout_turn_ended";
    if ((ended && this.status !== "blocked") || (cleared && !workingVisible))
      confirmation.turnEnded();
    return super.submitEvidence(kind, workingVisible, cause);
  }
}

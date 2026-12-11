/** Bind prompt confirmation to Codex hooks and fresh rendered edges (PRD §5.3, §5.7). */
import type { ElwoodWarningEvent } from "../../core/types.ts";
import { AgentSessionBase } from "../../runtime/session/base.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import type { CodexHookEventFor } from "../hooks/index.ts";
import { CodexInputConfirmation } from "./input-confirmation.ts";

export abstract class CodexPromptSession extends AgentSessionBase {
  abstract override emitWarnings(warnings: readonly ElwoodWarningEvent[]): void;
  readonly inputConfirmation = new CodexInputConfirmation(this);

  private matchesSession(nativeSessionId: string): boolean {
    const expected = this.record.codex.resumeId;
    return expected === undefined || expected === nativeSessionId;
  }

  ownsPromptStop(event: CodexHookEventFor<"Stop">): boolean {
    return (
      this.matchesSession(event.session_id) && this.inputConfirmation.acceptsStop(event.turn_id)
    );
  }

  observePromptSubmit(event: CodexHookEventFor<"UserPromptSubmit">): void {
    if (this.matchesSession(event.session_id))
      this.inputConfirmation.observeSubmit(event.turn_id, event.prompt);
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
    const renderedEnd = kind === "rendered_turn_ended";
    const ended = renderedEnd || kind === "hook_turn_ended";
    if ((ended && this.status !== "blocked") || (cleared && !workingVisible)) {
      if (renderedEnd) confirmation.confirmStopRender();
      confirmation.turnEnded();
      if (confirmation.awaitsSuccessor) {
        const reason = "awaiting the newer Codex prompt's turn";
        // The dialog is gone. Keep the queue suspended in running so the successor can end.
        if (cleared) return super.submitEvidence(kind, true, reason);
        return this.statusEngine.submit(kind, { holdReason: reason });
      }
    }
    return super.submitEvidence(kind, workingVisible, cause);
  }
}

/** Correlated Claude hook decisions gate live discovery (PRD §5.10). */

import { runContained, runEach } from "../../core/contained.ts";
import { questionEndUnconfirmedWarning } from "../../core/warnings/questions.ts";
import { AgentSessionBase } from "../../runtime/session/base.ts";
import type { StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import { cachedLiveSnapshot } from "../../terminal/cursor.ts";
import type { ClaudeHookEvent, ClaudeHookResult } from "../hooks/index.ts";
import { ClaudeQuestionHookGate } from "../questions/hook-decisions.ts";
import { ClaudeQuestionIdleRecovery } from "../questions/idle-recovery.ts";
import { ClaudeQuestionAdapter } from "../questions/index.ts";

export abstract class ClaudeQuestionsSession extends AgentSessionBase {
  // ClaudeSessionImpl configures synchronously before the bridge can obtain the instance.
  private questionHookGate!: ClaudeQuestionHookGate;
  private awaitingDismissalFrame = false;
  protected configureClaudeQuestions(): void {
    this.configureQuestions((registry) => {
      const liveIdle = () =>
        !(this.closing.signal.aborted || this.inputBlocking || this.automationInputBlocking) &&
        this.composerIsEmpty(cachedLiveSnapshot(this.terminal).text);
      const recovery = new ClaudeQuestionIdleRecovery(liveIdle, () =>
        runContained(() =>
          runEach(
            () => this.questionHookGate.expireIdleQuestions(),
            () => this.emitWarnings([questionEndUnconfirmedWarning(this.elwoodSessionId)]),
          ),
        ),
      );
      this.closing.signal.addEventListener("abort", () => recovery.cancel(), { once: true });
      const gate = new ClaudeQuestionHookGate(
        new ClaudeQuestionAdapter(registry),
        (held, ended) => {
          this.awaitingDismissalFrame = false;
          if (held) this.submitEvidence("blocking_prompt_shown", false, "AskUserQuestion hook");
          else if (!(this.inputBlocking || this.automationInputBlocking)) {
            const mayHaveReturnedToIdle = ended === "dismissed" || ended === "composer";
            const idle =
              ended === "failed" || ended === "expired" || (mayHaveReturnedToIdle && liveIdle());
            this.awaitingDismissalFrame = mayHaveReturnedToIdle && !idle;
            this.submitEvidence("blocking_prompt_cleared", !idle, "AskUserQuestion released");
          }
        },
        recovery,
        () => {
          if (this.awaitingDismissalFrame && liveIdle()) {
            this.awaitingDismissalFrame = false;
            this.submitEvidence(
              "rendered_turn_ended",
              false,
              "Idle composer after question dismissal",
            );
          }
        },
      );
      this.questionHookGate = gate;
      return gate;
    });
  }
  override submitEvidence(kind: StatusEvidenceKind, workingVisible?: boolean, cause?: string) {
    if (kind === "caller_submitted" || kind === "rendered_turn_started")
      this.awaitingDismissalFrame = false;
    if (kind === "blocking_prompt_cleared" && this.questionHookGate?.hasHookHold)
      return this.statusEngine.submit(kind, {
        holdReason: "AskUserQuestion awaits a native result",
      });
    return super.submitEvidence(kind, workingVisible, cause);
  }
  captureQuestionStop(promptId: string | undefined): () => void {
    return this.questionHookGate.captureStop(promptId);
  }
  resolveQuestionHook(event: ClaudeHookEvent, result: ClaudeHookResult): void {
    this.questionHookGate.resolveHookResult(event, result);
  }
}

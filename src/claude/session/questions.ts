/** Correlated Claude hook decisions gate live discovery (PRD §5.10). */

import { runContained } from "../../core/contained.ts";
import type { ClaudeEventMap } from "../../core/types.ts";
import { questionEndUnconfirmedWarning } from "../../core/warnings/questions.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import { AgentSessionBase } from "../../runtime/session/base.ts";
import type { StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import { cachedLiveSnapshot, captureRenderProgress } from "../../terminal/cursor.ts";
import type { ClaudeHookEvent, ClaudeHookResult } from "../hooks/index.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";
import { ClaudeQuestionHookGate, questionHoldEndPolicy } from "../questions/hook-decisions.ts";
import { ClaudeQuestionIdleRecovery } from "../questions/idle-recovery.ts";
import { ClaudeQuestionAdapter } from "../questions/index.ts";

export abstract class ClaudeQuestionsSession extends AgentSessionBase {
  // ClaudeSessionImpl configures synchronously before the bridge can obtain the instance.
  private questionHookGate!: ClaudeQuestionHookGate;
  private awaitingDismissalFrame = false;
  protected configureClaudeQuestions(emitter: TypedEmitter<ClaudeEventMap>): void {
    this.configureQuestions((registry) => {
      // The question observer sees this completed frame before inputBlocking is updated.
      let paintedSinceSubmit: (() => boolean) | undefined;
      const liveIdle = () =>
        !this.closing.signal.aborted &&
        paintedSinceSubmit?.() !== false &&
        this.composerIsEmpty(cachedLiveSnapshot(this.terminal).text);
      const recovery = new ClaudeQuestionIdleRecovery(liveIdle, () =>
        runContained(() =>
          this.questionHookGate.expireIdleQuestions(() =>
            this.emitWarnings([questionEndUnconfirmedWarning(this.elwoodSessionId)]),
          ),
        ),
      );
      this.closing.signal.addEventListener("abort", () => recovery.cancel(), { once: true });
      const adapter = new ClaudeQuestionAdapter(registry, {
        activePromptId: () => this.promptSubmissions?.activeNativeTurnId,
        captureSubmission: () => this.stopCompletion.captureSubmissionGeneration(),
      });
      const off = emitter.on("hook", (event) => {
        if (event.hook_event_name === "UserPromptSubmit" && event["agent_id"] === undefined) {
          // Hook outcomes and frame observers can re-read the last pre-submit snapshot.
          paintedSinceSubmit = captureRenderProgress(this.terminal, "pty");
          recovery.cancel();
          adapter.turns.notePromptSubmit(claudePromptId(event["prompt_id"]));
        }
      });
      this.closing.signal.addEventListener("abort", off, { once: true });
      const gate = new ClaudeQuestionHookGate(
        adapter,
        (held, ended) => {
          this.awaitingDismissalFrame = false;
          if (held) this.submitEvidence("blocking_prompt_shown", false, "AskUserQuestion hook");
          else if (!(this.inputBlocking || this.automationInputBlocking)) {
            const { readiness } = questionHoldEndPolicy(ended);
            const needsIdleComposer = readiness === "verify_idle";
            const canReleaseToReady = readiness === "ready" || (needsIdleComposer && liveIdle());
            this.awaitingDismissalFrame = needsIdleComposer && !canReleaseToReady;
            const evidence =
              canReleaseToReady && this.status === "running"
                ? "rendered_turn_ended"
                : "blocking_prompt_cleared";
            this.submitEvidence(evidence, !canReleaseToReady, "AskUserQuestion released");
          }
        },
        recovery,
        () => {
          if (
            this.awaitingDismissalFrame &&
            !this.inputBlocking &&
            !this.automationInputBlocking &&
            liveIdle()
          ) {
            this.awaitingDismissalFrame = false;
            // Dismissal already cleared its own block. A later dialog owns its clearance.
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
    const isTurnEnd = kind === "rendered_turn_ended" || kind === "hook_turn_ended";
    if (
      (isTurnEnd && this.questionHookGate?.hasCandidates) ||
      (kind === "blocking_prompt_cleared" && this.questionHookGate?.hasHookHold)
    )
      return this.statusEngine.submit(kind, {
        holdReason: "AskUserQuestion awaits a native result",
      });
    if (kind === "rendered_turn_ended" && this.awaitingDismissalFrame)
      return this.statusEngine.submit(kind, {
        holdReason: "Question dismissal awaits an idle composer",
      });
    return super.submitEvidence(kind, workingVisible, cause);
  }
  captureQuestionTurnEnd(event: ClaudeHookEvent, promptId: string | undefined) {
    if (event["agent_id"] !== undefined) return undefined;
    if (event.hook_event_name === "StopFailure")
      return this.questionHookGate.captureTurnEnd(promptId, "failed");
    if (event.hook_event_name === "Stop") return this.questionHookGate.captureTurnEnd(promptId);
    return undefined;
  }
  resolveQuestionHook(event: ClaudeHookEvent, result: ClaudeHookResult): void {
    this.questionHookGate.resolveHookResult(event, result);
  }
}

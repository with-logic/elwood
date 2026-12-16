/** Correlated Claude hook decisions and verified-idle question recovery (PRD §5.10). */

import { runContained } from "../../../core/contained.ts";
import type { FrameFactReader } from "../../../core/screen-facts.ts";
import type { ClaudeEventMap, ElwoodWarningEvent } from "../../../core/types.ts";
import { questionEndUnconfirmedWarning } from "../../../core/warnings/questions.ts";
import type { TypedEmitter } from "../../../events/emitter.ts";
import { AgentSessionBase } from "../../../runtime/session/base.ts";
import { onCallerInput } from "../../../runtime/session/session-input.ts";
import type { InputGateCheck } from "../../../runtime/session/unchecked-startup.ts";
import type { StatusEvidenceKind } from "../../../runtime/status-evidence.ts";
import { liveClaudeIdleComposer } from "../../composer/idle.ts";
import type { ClaudeHookEvent, ClaudeHookEventFor } from "../../hooks/index.ts";
import {
  ClaudeQuestionHookGate,
  type QuestionHookSettlement,
} from "../../questions/hook-decisions.ts";
import { ClaudeQuestionIdleRecovery } from "../../questions/idle-recovery.ts";
import { ClaudeQuestionAdapter } from "../../questions/index.ts";
import { ClaudeQuestionStatus } from "./status.ts";

export abstract class ClaudeQuestionsSession extends AgentSessionBase {
  // ClaudeSessionImpl configures synchronously before the bridge can obtain the instance.
  private questionHookGate!: ClaudeQuestionHookGate;
  private questionAdapter!: ClaudeQuestionAdapter;
  private questionRecovery?: ClaudeQuestionIdleRecovery;
  private questionStatus?: ClaudeQuestionStatus;

  protected configureClaudeQuestions(
    emitter: TypedEmitter<ClaudeEventMap>,
    readFacts: FrameFactReader,
  ): void {
    const composer = liveClaudeIdleComposer(() => this.terminal, readFacts);
    const recovery = new ClaudeQuestionIdleRecovery(
      this.terminal,
      (text) => {
        if (this.closing.signal.aborted || !composer(text)) return false;
        const { facts } = readFacts({ text, title: this.terminal.title });
        return !(facts.working_visible || facts.blocking_prompt_visible);
      },
      (stillIdle) => this.expireIdleQuestions(stillIdle),
      () => this.releaseExpiredQuestion(),
    );
    this.questionRecovery = recovery;
    const offInput = onCallerInput(this.terminal, () => {
      recovery.invalidate();
      this.questionStatus?.noteCallerInput();
    });
    const offHook = emitter.on("hook", (event) => {
      if (event.hook_event_name === "UserPromptSubmit" && event["agent_id"] === undefined)
        recovery.invalidate();
    });
    this.closing.signal.addEventListener(
      "abort",
      () => {
        offInput();
        offHook();
        recovery.invalidate();
      },
      { once: true },
    );
    this.configureQuestions((registry) => {
      this.questionAdapter = new ClaudeQuestionAdapter(
        registry,
        {
          activePromptId: () => this.promptSubmissions?.activeNativeTurnId,
          captureSubmissionGeneration: () => this.stopCompletion.captureSubmissionGeneration(),
        },
        () =>
          this.emitWarningLater({
            elwoodSessionId: this.elwoodSessionId,
            agent: "claude",
            source: "lifecycle",
            code: "question_automation_disabled",
            severity: "warning",
            message:
              "Claude question metadata exceeded its budget. Use the terminal until the question closes.",
            raw: "",
          }),
        this.terminal,
      );
      this.questionStatus = new ClaudeQuestionStatus(
        this,
        registry,
        // Raised requests are indexed before their observer runs.
        (id) => this.questionAdapter.hooks.candidates.get(registry.keyFor(id)!),
        emitter,
        () => this.reportQuestionStatusObserverFailure(),
        readFacts,
        composer,
      );
      this.questionHookGate = new ClaudeQuestionHookGate(this.questionAdapter, recovery);
      return this.questionHookGate;
    });
  }
  private expireIdleQuestions(stillIdle: () => boolean): boolean {
    let expired = false;
    runContained(() =>
      this.questionHookGate.expireIdleQuestions(() => {
        expired = true;
        this.emitWarnings([questionEndUnconfirmedWarning(this.elwoodSessionId)]);
      }, stillIdle),
    );
    return expired;
  }
  private releaseExpiredQuestion(): void {
    // A closed answer may still be unwinding. Its write reservation continues to gate
    // physical input independently of the native turn's readiness.
    const turnIsRunning = this.status === "running";
    const holdsCleared = !(
      this.inputBlocking ||
      this.automationInputBlocking ||
      this.questionHookGate.blocksInput()
    );
    if (turnIsRunning && holdsCleared)
      runContained(() =>
        this.submitEvidence("rendered_turn_ended", false, "Idle composer after question expiry"),
      );
  }
  override setQuestionRenderObserverFailureReporter(report: () => void): void {
    super.setQuestionRenderObserverFailureReporter(report);
    this.questionStatus?.setFrameObserverFailureReporter(report);
  }
  override submitEvidence(kind: StatusEvidenceKind, workingVisible?: boolean, cause?: string) {
    const clearance = this.questionStatus?.clearance(kind);
    if (clearance === "hold")
      return this.statusEngine.submit(kind, {
        holdReason: "Awaiting the Claude question's turn event or another prompt's clearance",
      });
    if (clearance)
      return super.submitEvidence("blocking_prompt_cleared", clearance === "running", cause);
    if (this.questionAdapter?.hooks.directAnswer.holdsInput) {
      if (kind === "blocking_prompt_cleared")
        return super.submitEvidence(kind, true, "Directly answered Claude turn continues");
      if (kind === "rendered_turn_ended" && this.status === "running")
        this.questionAdapter.hooks.directAnswer.clear();
      else if (kind === "hook_turn_ended" || kind === "rendered_turn_ended")
        return this.statusEngine.submit(kind, {
          holdReason: "Awaiting the directly answered Claude turn’s ending",
        });
    }
    return super.submitEvidence(kind, workingVisible, cause);
  }
  protected override isInputBlocked(check?: InputGateCheck): boolean {
    return (
      this.questionAdapter?.hooks.directAnswer.holdsInput ||
      this.questionRecovery?.holdsInput === true ||
      super.isInputBlocked(check)
    );
  }
  noteQuestionPromptSubmit(
    promptId: string | undefined,
    kind: "main" | "same_turn_guidance",
    event: ClaudeHookEventFor<"UserPromptSubmit">,
  ): void {
    this.questionAdapter.turns.notePromptSubmit(promptId, kind);
    if (kind === "main" && promptId !== undefined) {
      const current = this.questionAdapter.turns.captureSubmissionGeneration();
      this.questionStatus?.captureTurnStart(event, () => current?.() === true);
    }
  }
  confirmQuestionTurnStart(event: ClaudeHookEventFor<"UserPromptSubmit">): void {
    this.questionStatus?.confirmTurnStart(event);
  }
  captureQuestionTurnEnd(event: ClaudeHookEvent, promptId: string | undefined) {
    if (event["agent_id"] !== undefined) return undefined;
    if (event.hook_event_name !== "Stop" && event.hook_event_name !== "StopFailure")
      return undefined;
    const ending = this.questionHookGate.captureTurnEnd(promptId);
    const finishQuestionStatus = this.questionStatus?.captureTurnEnd(ending.ownsHookOwner);
    const release = this.questionAdapter.hooks.directAnswer.captureEnd(ending);
    return {
      ...ending,
      finish: () => {
        const releasedOwnerIsCurrent = release();
        try {
          ending.finish();
        } finally {
          finishQuestionStatus?.();
          if (event.hook_event_name === "StopFailure") {
            if (releasedOwnerIsCurrent?.())
              this.submitEvidence("hook_turn_ended", false, "Directly answered Claude turn failed");
            else if (finishQuestionStatus) this.submitEvidence("hook_turn_ended");
          }
        }
      },
    };
  }
  /** Delivers a warning once the code that found it has returned, so no listener reenters it. */
  protected emitWarningLater(warning: ElwoodWarningEvent): void {
    queueMicrotask(() => runContained(() => this.emitWarnings([warning])));
  }
  withQuestionHook<T>(
    event: ClaudeHookEvent,
    register: (settle: QuestionHookSettlement) => void,
    publish: () => T,
  ): T {
    return this.questionHookGate.withInvocation(event, register, publish);
  }
}

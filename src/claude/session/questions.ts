/** Correlated Claude hook decisions and verified-idle question recovery (PRD §5.10). */
import { runContained } from "../../core/contained.ts";
import type { FrameFactReader } from "../../core/screen-facts.ts";
import type { ClaudeEventMap, ElwoodWarningEvent } from "../../core/types.ts";
import { questionEndUnconfirmedWarning } from "../../core/warnings/questions.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import { AgentSessionBase } from "../../runtime/session/base.ts";
import { onCallerInput } from "../../runtime/session/session-input.ts";
import type { StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import { liveClaudeIdleComposer } from "../composer/idle.ts";
import type { ClaudeHookEvent } from "../hooks/index.ts";
import { type QuestionHoldEnd, questionEndReadiness } from "../questions/hold-status.ts";
import {
  ClaudeQuestionHookGate,
  type QuestionHookSettlement,
} from "../questions/hook-decisions.ts";
import { ClaudeQuestionIdleRecovery } from "../questions/idle-recovery.ts";
import { ClaudeQuestionAdapter } from "../questions/index.ts";

export abstract class ClaudeQuestionsSession extends AgentSessionBase {
  // ClaudeSessionImpl configures synchronously before the bridge can obtain the instance.
  private questionHookGate!: ClaudeQuestionHookGate;
  private questionAdapter!: ClaudeQuestionAdapter;
  private questionRecovery?: ClaudeQuestionIdleRecovery;
  private awaitingQuestionIdle = false;
  private otherPromptBlocks = false;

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
    const offInput = onCallerInput(this.terminal, recovery.invalidate);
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
      this.questionHookGate = new ClaudeQuestionHookGate(
        this.questionAdapter,
        recovery,
        (held, end) => this.questionHoldChanged(held, end),
        () => this.checkDismissalFrame(),
      );
      return this.questionHookGate;
    });
  }
  private questionHoldChanged(held: boolean, end?: QuestionHoldEnd): void {
    this.awaitingQuestionIdle = false;
    if (held) {
      super.submitEvidence("blocking_prompt_shown", false, "AskUserQuestion hook");
      return;
    }
    const policy = questionEndReadiness(end);
    if (policy === "closed" || this.closing.signal.aborted) return;
    const ready = policy === "ready" || (policy === "verify_idle" && this.verifiedQuestionIdle);
    this.awaitingQuestionIdle = policy === "verify_idle" && !ready;
    if (this.otherInputBlocks) return;
    // An answer resumes the turn. Stop applies its own authenticated readiness after closure.
    if (ready && this.status === "blocked")
      this.clearDialogAtTurnEnd(end === "failed" ? "hook_turn_ended" : "rendered_turn_ended");
    else if (ready) this.submitEvidence("rendered_turn_ended", false, "AskUserQuestion released");
    else this.submitEvidence("blocking_prompt_cleared", true, "AskUserQuestion released");
  }
  protected abstract clearDialogAtTurnEnd(
    evidence: "hook_turn_ended" | "rendered_turn_ended",
  ): void;
  private get verifiedQuestionIdle(): boolean {
    return this.questionRecovery!.hasVerifiedIdlePaint;
  }
  private get otherInputBlocks(): boolean {
    return this.otherPromptBlocks || this.inputBlocking || this.automationInputBlocking;
  }
  private checkDismissalFrame(): void {
    if (this.awaitingQuestionIdle && !this.otherInputBlocks && this.verifiedQuestionIdle) {
      this.awaitingQuestionIdle = false;
      if (this.status === "blocked") this.clearDialogAtTurnEnd("rendered_turn_ended");
      else
        this.submitEvidence("rendered_turn_ended", false, "Idle composer after question dismissal");
    }
  }
  override submitEvidence(kind: StatusEvidenceKind, workingVisible?: boolean, cause?: string) {
    if (kind === "blocking_prompt_shown") this.otherPromptBlocks = true;
    const promptCleared = kind === "blocking_prompt_cleared";
    const promptClearedToIdle = promptCleared && !workingVisible;
    if (promptCleared) this.otherPromptBlocks = false;
    if (this.awaitingQuestionIdle && promptClearedToIdle && this.verifiedQuestionIdle)
      this.awaitingQuestionIdle = false;
    if (kind === "caller_submitted" || kind === "rendered_turn_started")
      this.awaitingQuestionIdle = false;
    const hookHoldsPrompt = promptCleared && this.questionHookGate?.hasHookHold;
    const turnEnded = kind === "rendered_turn_ended" || kind === "hook_turn_ended";
    const candidatesHoldTurn =
      turnEnded && (this.questionHookGate?.waitingForStop || this.questionAdapter?.hasCandidates);
    const dismissalNeedsIdle =
      this.awaitingQuestionIdle && (promptClearedToIdle || kind === "rendered_turn_ended");
    if (hookHoldsPrompt || candidatesHoldTurn || dismissalNeedsIdle)
      return this.statusEngine.submit(kind, {
        holdReason: "AskUserQuestion awaits native clearance",
      });
    const decision = super.submitEvidence(kind, workingVisible, cause);
    if (kind === "startup_usable" && decision.to && this.questionHookGate?.hasHookHold)
      this.questionHoldChanged(true);
    return decision;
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
    const holdsCleared = !(this.otherInputBlocks || this.questionHookGate.blocksInput());
    if (turnIsRunning && holdsCleared)
      runContained(() =>
        this.submitEvidence("rendered_turn_ended", false, "Idle composer after question expiry"),
      );
  }
  protected override isInputBlocked(): boolean {
    return (
      this.awaitingQuestionIdle ||
      this.questionRecovery?.holdsInput === true ||
      super.isInputBlocked()
    );
  }
  noteQuestionPromptSubmit(
    promptId: string | undefined,
    kind: "main" | "same_turn_guidance",
  ): void {
    this.questionAdapter.turns.notePromptSubmit(promptId, kind);
  }
  captureQuestionTurnEnd(event: ClaudeHookEvent, promptId: string | undefined) {
    if (event["agent_id"] !== undefined) return undefined;
    if (event.hook_event_name === "Stop" || event.hook_event_name === "StopFailure")
      return this.questionHookGate.captureTurnEnd(
        promptId,
        event.hook_event_name === "StopFailure" ? "failed" : "turn_end",
      );
    return undefined;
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

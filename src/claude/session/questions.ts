/** Correlated Claude hook decisions and verified-idle question recovery (PRD §5.10). */
import { runContained } from "../../core/contained.ts";
import { readScreenFacts } from "../../core/screen-facts.ts";
import type { ClaudeEventMap } from "../../core/types.ts";
import { questionEndUnconfirmedWarning } from "../../core/warnings/questions.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import { AgentSessionBase } from "../../runtime/session/base.ts";
import { onCallerInput } from "../../runtime/session/session-input.ts";
import type { ClaudeHookEvent, ClaudeHookResult } from "../hooks/index.ts";
import { ClaudeQuestionHookGate } from "../questions/hook-decisions.ts";
import { ClaudeQuestionIdleRecovery } from "../questions/idle-recovery.ts";
import { ClaudeQuestionAdapter } from "../questions/index.ts";

import { claudeScreenFactTable } from "../screen-table.ts";

export abstract class ClaudeQuestionsSession extends AgentSessionBase {
  // ClaudeSessionImpl configures synchronously before the bridge can obtain the instance.
  private questionHookGate!: ClaudeQuestionHookGate;
  private questionRecovery?: ClaudeQuestionIdleRecovery;

  protected configureClaudeQuestions(emitter: TypedEmitter<ClaudeEventMap>): void {
    const recovery = new ClaudeQuestionIdleRecovery(
      this.terminal,
      (text) => this.questionComposerIdle(text),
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
      this.questionHookGate = new ClaudeQuestionHookGate(
        new ClaudeQuestionAdapter(registry),
        recovery,
      );
      return this.questionHookGate;
    });
  }
  private questionComposerIdle(text: string): boolean {
    if (this.closing.signal.aborted || !this.composerIsEmpty(text)) return false;
    const { facts } = readScreenFacts(claudeScreenFactTable, { text, title: this.terminal.title });
    return !(facts.working_visible || facts.blocking_prompt_visible);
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
    if (
      this.status === "running" &&
      !this.inputBlocking &&
      !this.automationInputBlocking &&
      !this.questionHookGate.blocksInput()
    )
      runContained(() =>
        this.submitEvidence("rendered_turn_ended", false, "Idle composer after question expiry"),
      );
  }
  protected override isInputBlocked(): boolean {
    return this.questionRecovery?.holdsInput === true || super.isInputBlocked();
  }
  resolveQuestionHook(event: ClaudeHookEvent, result: ClaudeHookResult): void {
    this.questionHookGate.resolveHookResult(event, result);
  }
}

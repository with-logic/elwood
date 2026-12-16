/** Shared native question controls layered over lifecycle (PRD §5.10). */

import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import type { QuestionAdapter } from "../../core/questions/adapter.ts";
import { SessionQuestions } from "../../core/questions/controller.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type {
  ElwoodQuestionAnswer,
  ElwoodQuestionAnswerOptions,
} from "../../core/questions/types.ts";
import type { TerminalReplayBuffer } from "../../core/terminal-replay.ts";
import type { PtyProcess } from "../../pty/types.ts";
import type { PersistedLoopDefinition } from "../../state/loop-store.ts";
import type { SessionRuntime } from "../../state/runtime-paths.ts";
import type { SessionRecord } from "../../state/store.ts";
import type { SessionInputOwnership } from "./session-input.ts";
import { SessionStatsReader } from "./stats.ts";
import type { SessionStatusEmitter } from "./status-wiring.ts";
import type { InputGateCheck } from "./unchecked-startup.ts";

export abstract class QuestionSessionBase extends SessionStatsReader {
  private readonly questions: SessionQuestions;
  protected constructor(
    agent: ElwoodAgentKind,
    record: SessionRecord,
    stateDir: string,
    runtime: SessionRuntime,
    pty: PtyProcess,
    input: SessionInputOwnership,
    events: SessionStatusEmitter,
    replay: TerminalReplayBuffer,
    loops: readonly PersistedLoopDefinition[],
  ) {
    super(agent, record, stateDir, runtime, pty, input, events, replay, loops);
    this.questions = new SessionQuestions(
      agent,
      record.elwoodSessionId,
      events,
      input.automated,
      () => input.signal(),
      this.closing.signal,
    );
  }
  protected configureQuestions(factory: (registry: QuestionRegistry) => QuestionAdapter): void {
    this.questions.configure(factory);
  }
  setQuestionRenderObserverFailureReporter(report: () => void): void {
    this.questions.setRenderObserverFailureReporter(report);
  }
  protected reportQuestionStatusObserverFailure(): void {
    this.questions.reportObserverFailure("status");
  }
  protected revokeQuestionAnswer(): void {
    this.questions.revoke();
  }
  protected override isInputBlocked(check?: InputGateCheck): boolean {
    return super.isInputBlocked(check) || this.questions.blocksInput();
  }
  listQuestions() {
    return this.inSession(() => this.questions.list(), true);
  }
  answerQuestions(
    requestId: string,
    answers: readonly ElwoodQuestionAnswer[],
    options?: ElwoodQuestionAnswerOptions,
  ): Promise<void> {
    return this.inSession(() => this.questions.answer(requestId, answers, options));
  }
}

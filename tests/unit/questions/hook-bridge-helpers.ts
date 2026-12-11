/** Simulate one bridge continuation per frozen hook invocation. */
import type { ClaudeHookResult } from "../../../src/claude/hooks/index.ts";
import {
  ClaudeQuestionHookGate,
  type QuestionHookSettlement,
} from "../../../src/claude/questions/hook-decisions.ts";
import type { ElwoodActivityEvent } from "../../../src/core/activity/index.ts";
import { record } from "../../../src/core/activity/meta.ts";

export class TestClaudeQuestionHookGate extends ClaudeQuestionHookGate {
  private readonly outcomes = new WeakMap<object, QuestionHookSettlement>();

  override observe(event: ElwoodActivityEvent): boolean {
    const hook = record(event.raw);
    if (this.outcomes.has(hook)) return super.observe(event);
    return this.withInvocation(
      hook,
      (settle) => this.outcomes.set(hook, settle),
      () => super.observe(event),
    );
  }

  resolveHookResult(raw: unknown, result: ClaudeHookResult): void {
    this.outcomes.get(record(raw))?.(result);
  }
}

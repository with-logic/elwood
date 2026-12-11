/** Native frames and physical submit generations for C-QUESTION-03. */
import { ClaudeQuestionHookGate } from "../../../src/claude/questions/hook-decisions.ts";
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import { fixture, frame, registry } from "./helpers.ts";
import { nativeHook, nativeQuestions } from "./lifecycle-helpers.ts";

export function questionTurnHarness() {
  const requests = registry();
  let submission = 0;
  let activePromptId: string | undefined;
  const adapter = new ClaudeQuestionAdapter(requests, {
    activePromptId: () => activePromptId,
    captureSubmissionGeneration: () => {
      const captured = submission;
      return () => submission === captured;
    },
  });
  const gate = new ClaudeQuestionHookGate(adapter);
  const ask = (toolUseId: string, promptId?: string) => {
    const questions = nativeQuestions.map((question) => ({
      ...question,
      question: question.question.replace("Which test", toolUseId),
    }));
    const hook = nativeHook("PreToolUse", {
      tool_use_id: toolUseId,
      prompt_id: promptId,
      tool_input: { questions },
    });
    gate.observe(hook);
    gate.resolveHookResult(hook.raw, undefined);
    gate.render(frame(fixture("questions").text.replaceAll("Which test", toolUseId)));
  };
  const submit = (promptId: string) => {
    submission++;
    activePromptId = promptId;
  };
  return { requests, gate, ask, submit, turns: adapter.turns };
}

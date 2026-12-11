/** Native hook and fenced-composer fixtures for Claude lifecycle regressions (PRD §4). */
import type { AskUserQuestionInput } from "../../../src/claude/hooks/tool-types.ts";
import type { ElwoodActivityEvent } from "../../../src/core/activity/index.ts";
import { definitions, frame } from "./helpers.ts";
export const nativeQuestions = definitions.map((question) => ({
  question: question.prompt,
  header: question.header,
  options: question.options,
  multiSelect: question.selection === "multiple",
})) satisfies AskUserQuestionInput["questions"];
export const singleQuestionToolInput = {
  questions: [
    {
      question: "Which test note?",
      header: "Note",
      multiSelect: false,
      options: [
        { label: "Brief (short)", description: "A short test note." },
        { label: "Detailed (long)", description: "A long test note." },
      ],
    },
  ] satisfies AskUserQuestionInput["questions"],
} satisfies AskUserQuestionInput;
/** Published request for singleQuestionToolInput, excluding process-generated IDs. */
export const expectedSingleQuestionRequest = {
  agent: "claude",
  delivery: "blocking",
  questions: [
    {
      prompt: "Which test note?",
      header: "Note",
      options: singleQuestionToolInput.questions[0]!.options,
      selection: "single",
      textMode: "alternative",
      supportsSecretInput: false,
    },
  ],
} as const;
export function nativeHook(name = "PreToolUse", extra: Readonly<Record<string, unknown>> = {}) {
  return {
    elwoodSessionId: "s",
    agent: "claude",
    source: "hook",
    kind: "hook",
    label: name,
    raw: {
      hook_event_name: name,
      tool_name: "AskUserQuestion",
      tool_use_id: "native",
      tool_input: { questions: nativeQuestions } satisfies AskUserQuestionInput,
      ...extra,
    },
  } as const satisfies ElwoodActivityEvent;
}
/** What a completion reports, keyed by question prompt. */
export type ReportedAnswers = NonNullable<AskUserQuestionInput["answers"]>;
/** A completion reporting these answers in its `tool_input`, as Claude's PostToolUse does. */
export function answeredHook(
  answers: ReportedAnswers,
  toolInput: AskUserQuestionInput = { questions: nativeQuestions },
) {
  return nativeHook("PostToolUse", { tool_input: { ...toolInput, answers } });
}
export function composer() {
  return {
    ...frame("Claude Code v2.1.305\n────\n❯ \n────\n⏸ manual mode on · ? for shortcuts"),
    cursorX: 2,
    cursorVisible: true,
  };
}

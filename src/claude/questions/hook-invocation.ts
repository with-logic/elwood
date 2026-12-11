/** Bind one Claude bridge request to its own caller settlement (PRD §5.10). */
import type { ClaudeHookEvent, ClaudeHookResult } from "../hooks/index.ts";

export type QuestionHookSettlement = (result: ClaudeHookResult) => void;
export type RegisterQuestionHookSettlement = (settle: QuestionHookSettlement) => void;
export type PublishQuestionHook = (
  event: ClaudeHookEvent,
  register: RegisterQuestionHookSettlement,
  publish: () => void,
) => void;

/** Retain one settlement on the bridge invocation that publishes the native activity. */
export function captureQuestionHook(event: ClaudeHookEvent, withInvocation?: PublishQuestionHook) {
  let settle: QuestionHookSettlement | undefined;
  return {
    publish(publish: () => void): void {
      if (withInvocation) {
        withInvocation(
          event,
          (callback) => {
            settle = callback;
          },
          publish,
        );
      } else publish();
    },
    settle: (result: ClaudeHookResult) => settle?.(result),
  };
}

export function isQuestionRequestHook(hook: Readonly<Record<string, unknown>>): boolean {
  return (
    hook["tool_name"] === "AskUserQuestion" &&
    (hook["hook_event_name"] === "PreToolUse" || hook["hook_event_name"] === "PermissionRequest")
  );
}

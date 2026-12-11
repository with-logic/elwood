/** Bind a caller hook to the Claude tool-call generations present at arrival (PRD §5.10). */
import { record } from "../../core/activity/meta.ts";
import type { ClaudeHookResult } from "../hooks/index.ts";
import { claudePromptId, claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import { isQuestions } from "../validate/tool-values.ts";
import type { Candidate } from "./candidate.ts";
import { matchesNativeQuestions } from "./correlation.ts";
import { claudeToolUseId } from "./hook-evidence.ts";

export type QuestionHookBinding = {
  /** Possible matches are suspended while the caller decides. */
  readonly targets: readonly Candidate[];
  /** Only a uniquely bound candidate owns the caller's decision. */
  readonly candidate: Candidate | undefined;
  readonly isPermissionRequest: boolean;
  readonly created: boolean;
};

/** Bind both delivery orders before recording a caller decision or publishing a screen. */
export function bindQuestionHook(
  candidates: ReadonlyMap<string, Candidate>,
  raw: unknown,
  activePromptId: string | undefined,
  create: (
    key: string,
    questions: AskUserQuestionInput["questions"],
    promptId: string | undefined,
  ) => Candidate | undefined,
): QuestionHookBinding {
  const hook = record(raw);
  const isPermissionRequest = hook["hook_event_name"] === "PermissionRequest";
  const questions = record(hook["tool_input"])["questions"];
  if (!(isQuestions(questions) && questions.length))
    return { targets: [], candidate: undefined, isPermissionRequest, created: false };
  const toolUseId = claudeToolUseId(hook["tool_use_id"]);
  const promptId = claudePromptId(hook["prompt_id"]) ?? activePromptId;
  const compatible = [...candidates.values()].filter(
    (candidate) =>
      claudePromptIdsCompatible(promptId, candidate.promptId) &&
      matchesNativeQuestions(questions, candidate.questions),
  );
  const exact =
    toolUseId === undefined
      ? []
      : compatible.filter(
          (candidate) =>
            candidate.preToolUseId === toolUseId ||
            candidate.permissionRequestToolUseId === toolUseId,
        );
  const targets = exact.length
    ? exact
    : compatible.filter(
        (candidate) =>
          toolUseId === undefined ||
          (isPermissionRequest ? !candidate.sawPermissionRequest : !candidate.sawPreToolUse),
      );
  let created = false;
  if (!targets.length) {
    const key = toolUseId ?? JSON.stringify(questions);
    const candidate = create(key, questions, promptId);
    if (candidate) {
      targets.push(candidate);
      created = true;
    }
  }
  const candidate = targets.length === 1 ? targets[0] : undefined;
  if (candidate) {
    candidate.promptId ??= promptId;
    if (isPermissionRequest) {
      candidate.sawPermissionRequest = true;
      candidate.permissionRequestToolUseId ??= toolUseId;
    } else {
      candidate.sawPreToolUse = true;
      candidate.preToolUseId ??= toolUseId;
    }
  }
  return { targets, candidate, isPermissionRequest, created };
}

/** A caller may answer, deny, or replace the question definitions before the CLI draws them. */
function callerOwnsQuestion(result: ClaudeHookResult, candidate: Candidate): boolean {
  const decision = record(result);
  const update = record(decision["updatedInput"]);
  const rewritten = update["questions"];
  return (
    decision["permissionDecision"] === "deny" ||
    decision["behavior"] === "deny" ||
    Object.keys(record(update["answers"])).length > 0 ||
    (rewritten !== undefined &&
      !(isQuestions(rewritten) && matchesNativeQuestions(rewritten, candidate.questions)))
  );
}

/** Release temporary holds and apply caller authority only to the original, uniquely bound call. */
export function settleQuestionHook(
  candidates: ReadonlyMap<string, Candidate>,
  binding: QuestionHookBinding,
  result: ClaudeHookResult,
  publish: (candidate: Candidate) => void,
  withdraw: (candidate: Candidate) => void,
): void {
  for (const candidate of binding.targets) {
    if (candidates.get(candidate.nativeKey) !== candidate) continue;
    candidate.pendingHooks--;
    if (candidate === binding.candidate) {
      if (callerOwnsQuestion(result, candidate)) {
        candidate.publishable = false;
        withdraw(candidate);
      } else if (binding.isPermissionRequest) candidate.confirmedByPermission = true;
    }
    if (candidate.publishable && candidate.confirmedByPermission && candidate.pendingHooks === 0)
      publish(candidate);
  }
}

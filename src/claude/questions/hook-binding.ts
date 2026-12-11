/** Bind a caller hook to the Claude tool-call generations present at arrival (PRD §5.10). */
import { record } from "../../core/activity/meta.ts";
import type { ClaudeHookResult } from "../hooks/index.ts";
import { claudePromptId, claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import { isQuestions } from "../validate/tool-values.ts";
import type { Candidate } from "./candidate.ts";
import { matchesNativeQuestions } from "./correlation.ts";

export type QuestionHookBinding = {
  readonly targets: readonly Candidate[];
  readonly permission: boolean;
  readonly created: boolean;
};

/** Bind both delivery orders before recording a caller decision or publishing a screen. */
export function bindQuestionHook(
  candidates: ReadonlyMap<string, Candidate>,
  raw: unknown,
  activePrompt: string | undefined,
  create: (
    key: string,
    questions: AskUserQuestionInput["questions"],
    prompt: string | undefined,
  ) => Candidate | undefined,
): QuestionHookBinding {
  const hook = record(raw);
  const permission = hook["hook_event_name"] === "PermissionRequest";
  const questions = record(hook["tool_input"])["questions"];
  if (!(isQuestions(questions) && questions.length))
    return { targets: [], permission, created: false };
  const id = claudePromptId(hook["tool_use_id"]);
  const prompt = claudePromptId(hook["prompt_id"]) ?? activePrompt;
  const compatible = [...candidates.values()].filter(
    (candidate) =>
      claudePromptIdsCompatible(prompt, candidate.promptId) &&
      matchesNativeQuestions(questions, candidate.questions),
  );
  const exact =
    id === undefined ? [] : compatible.filter((c) => c.preId === id || c.permissionId === id);
  const targets = exact.length
    ? exact
    : compatible.filter((c) => id === undefined || (permission ? !c.sawPermission : !c.sawPre));
  let created = false;
  if (!targets.length) {
    const key = id ?? JSON.stringify(questions);
    const candidate = create(key, questions, prompt);
    if (candidate) {
      targets.push(candidate);
      created = true;
    }
  }
  if (targets.length === 1) {
    const candidate = targets[0]!;
    candidate.promptId ??= prompt;
    if (permission) {
      candidate.sawPermission = true;
      candidate.permissionId ??= id;
    } else {
      candidate.sawPre = true;
      candidate.preId ??= id;
    }
  }
  return { targets, permission, created };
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
    if (callerOwnsQuestion(result, candidate)) {
      candidate.publishable = false;
      withdraw(candidate);
    } else if (binding.permission && binding.targets.length === 1)
      candidate.confirmedByPermission = true;
    if (candidate.publishable && candidate.confirmedByPermission && candidate.pendingHooks === 0)
      publish(candidate);
  }
}

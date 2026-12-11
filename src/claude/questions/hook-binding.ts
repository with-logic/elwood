/** Bind a caller hook to the Claude tool-call generations present at arrival (PRD §5.10). */
import { record } from "../../core/activity/meta.ts";
import type { ClaudeHookResult } from "../hooks/index.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";
import { isQuestions } from "../validate/tool-values.ts";
import type { Candidate } from "./candidate.ts";
import { matchesCandidateHook, matchesNativeQuestions } from "./correlation.ts";

export type QuestionHookBinding = {
  readonly targets: readonly Candidate[];
  readonly permission: boolean;
};

/** A PermissionRequest may have a different ID. Prefer an exact ID before using its content. */
export function bindQuestionHook(
  candidates: ReadonlyMap<string, Candidate>,
  raw: unknown,
): QuestionHookBinding {
  const hook = record(raw);
  const permission = hook["hook_event_name"] === "PermissionRequest";
  const questions = record(hook["tool_input"])["questions"];
  if (!isQuestions(questions)) return { targets: [], permission };
  const id = hook["tool_use_id"];
  const exact = typeof id === "string" ? candidates.get(id) : undefined;
  const pool = exact ? [exact] : [...candidates.values()];
  const targets = pool.filter((candidate) =>
    matchesCandidateHook(candidate, questions, id, hook["hook_event_name"]),
  );
  if (targets.length === 1) targets[0]!.promptId ??= claudePromptId(hook["prompt_id"]);
  return { targets, permission };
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

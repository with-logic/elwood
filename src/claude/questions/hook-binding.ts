/** Bind pending caller decisions to the native question generation present at arrival (PRD §5.10). */

import { record } from "../../core/activity/meta.ts";
import { digestPrompt } from "../../core/input/prompt-digest.ts";
import { claudeIdentifier } from "../hooks/identifier.ts";
import type { ClaudeHookResult } from "../hooks/index.ts";
import {
  boundedQuestionPromptId,
  type QuestionPromptId,
  questionPromptIdsCompatible,
} from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import { isQuestions } from "../validate/tool-values.ts";
import type { Candidate } from "./candidate.ts";
import { matchesNativeQuestions } from "./correlation.ts";
import { bytesPerCodeUnit } from "./hook-budget.ts";
import { closingFromStop } from "./stop-closure.ts";

import type { QuestionTurnHistory } from "./turn-end.ts";

type HookIdentity = Pick<
  Candidate,
  | "toolUseId"
  | "promptId"
  | "transcriptPath"
  | "oversizedPromptDigest"
  | "isSubmissionGenerationCurrent"
>;

type HookObservation = { readonly isPermissionRequest: boolean; readonly metadataOnly: boolean };

export type QuestionHookBinding = {
  /** Candidates held while the caller decides. Only a single target can own the outcome. */
  readonly targets: readonly Candidate[];
  /** Present when this hook allocated a new generation, including a replacement. */
  readonly created?: Candidate;
};

/**
 * A live pair needs complementary phases, a tool ID on at least one phase, and compatible provenance.
 * When beginHook has no caller decision to register, it selects metadata-only observation.
 * A repeated hook of the same kind can then refresh a candidate if both tool IDs are absent.
 * Both modes compare prompt IDs and the complete ordered question definitions.
 */
export function bindQuestionHook(
  candidates: Iterable<Candidate>,
  raw: unknown,
  turns: QuestionTurnHistory,
  metadataOnly: boolean,
  create: (
    identity: HookIdentity,
    questions: AskUserQuestionInput["questions"],
    previous: Candidate | undefined,
  ) => Candidate | undefined,
  acceptIds: (candidate: Candidate, addedBytes: number) => boolean,
): QuestionHookBinding {
  const hook = record(raw);
  const questions = record(hook["tool_input"])["questions"];
  if (!isQuestions(questions) || questions.length === 0) return { targets: [] };
  const identity = hookIdentity(hook, turns);
  const { toolUseId, promptId, transcriptPath } = identity;
  const isPermissionRequest = hook["hook_event_name"] === "PermissionRequest";
  const { exact, possibleOwners, sameToolUseId } = matchingCalls(candidates, questions, identity, {
    isPermissionRequest,
    metadataOnly,
  });
  // A contradictory payload for an existing, identified call replaces its prior generation.
  let targets = exact.length || sameToolUseId.length ? exact : possibleOwners;
  let created: Candidate | undefined;
  if (targets.length === 0) {
    if (sameToolUseId.length > 1) return { targets: sameToolUseId };
    created = create(identity, questions, sameToolUseId[0]);
    targets = created ? [created] : [];
  }
  if (targets.length === 1) {
    const candidate = targets[0]!;
    const addedBytes =
      learnedTextBytes(candidate.toolUseId, toolUseId) +
      learnedTextBytes(candidate.promptId ?? undefined, promptId ?? undefined) +
      learnedTextBytes(candidate.transcriptPath, transcriptPath);
    if (!acceptIds(candidate, addedBytes)) return { targets: [] };
    candidate.toolUseId ??= toolUseId;
    if (candidate.promptId === undefined) candidate.promptId = promptId;
    candidate.transcriptPath ??= transcriptPath;
    if (isPermissionRequest) candidate.sawPermissionRequest = true;
    else candidate.sawPreToolUse = true;
  }
  return created ? { targets, created } : { targets };
}

function hookIdentity(
  hook: Readonly<Record<string, unknown>>,
  turns: QuestionTurnHistory,
): HookIdentity {
  const rawPromptId = claudeIdentifier(hook["prompt_id"]) ?? turns.activePromptId();
  const boundedPromptId = boundedQuestionPromptId(rawPromptId);
  return {
    toolUseId: claudeIdentifier(hook["tool_use_id"]),
    promptId: boundedPromptId,
    oversizedPromptDigest: boundedPromptId === null ? digestPrompt(rawPromptId!) : undefined,
    isSubmissionGenerationCurrent: turns.captureSubmissionGeneration(),
    transcriptPath: claudeIdentifier(hook["transcript_path"]),
  };
}

function learnedTextBytes(current: string | undefined, next: string | undefined): number {
  return current === undefined && next !== undefined ? next.length * bytesPerCodeUnit : 0;
}

function matchingCalls(
  candidates: Iterable<Candidate>,
  questions: AskUserQuestionInput["questions"],
  identity: HookIdentity,
  observation: HookObservation,
) {
  const { toolUseId, promptId } = identity;
  const exact: Candidate[] = [];
  const possibleOwners: Candidate[] = [];
  let hasMirror = false;
  const sameToolUseId: Candidate[] = [];
  for (const candidate of candidates) {
    if (!canBindCandidate(candidate, promptId)) continue;
    if (candidate.toolUseId !== undefined && toolUseId !== undefined) {
      if (candidate.toolUseId !== toolUseId) continue;
      sameToolUseId.push(candidate);
      if (matchesNativeQuestions(questions, candidate.questions)) exact.push(candidate);
      continue;
    }
    const match = classifyHookCandidate(candidate, identity, observation);
    if (match && matchesNativeQuestions(questions, candidate.questions)) {
      possibleOwners.push(candidate);
      if (match === "mirror") hasMirror = true;
    }
  }
  // An anonymous pair alone opens a separate call. A possible owner alongside a mirror
  // makes that mirror ambiguous: both reserve the outcome, and neither can apply it.
  return { exact, possibleOwners: hasMirror ? possibleOwners : [], sameToolUseId };
}

function classifyHookCandidate(
  candidate: Candidate,
  { toolUseId, transcriptPath }: HookIdentity,
  { isPermissionRequest, metadataOnly }: HookObservation,
): "mirror" | "possible" | undefined {
  const hasConflictingTranscriptPaths =
    candidate.transcriptPath !== undefined &&
    transcriptPath !== undefined &&
    candidate.transcriptPath !== transcriptPath;
  if (hasConflictingTranscriptPaths) return undefined;
  const hasToolId = Boolean(candidate.toolUseId || toolUseId);
  if (!hasToolId && metadataOnly) return "mirror";
  if (isPermissionRequest ? candidate.sawPermissionRequest : candidate.sawPreToolUse)
    return undefined;
  return hasToolId ? "mirror" : "possible";
}

function canBindCandidate(candidate: Candidate, promptId: QuestionPromptId): boolean {
  return (
    !closingFromStop.has(candidate) &&
    candidate.isSubmissionGenerationCurrent?.() !== false &&
    questionPromptIdsCompatible(candidate.promptId, promptId)
  );
}

export function callerOwnsQuestion(result: ClaudeHookResult, candidate: Candidate): boolean {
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

/** Preserve independent Claude native question identities and matching evidence (PRD §5.10). */
import { digestPrompt } from "../../core/input/prompt-digest.ts";
import type { QuestionFrame } from "../../core/questions/adapter.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type { QuestionDefinition } from "../../core/questions/types.ts";
import { claudeComposerInputColumn } from "../composer/cursor.ts";
import { claudeEmptyInputRows } from "../composer/empty-input.ts";
import { claudeIdentifier } from "../hooks/identifier.ts";
import {
  boundedQuestionPromptId,
  claudePromptId,
  type QuestionPromptId,
  questionPromptIdsCompatible,
} from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import type { ClaudeExpectedAnswers } from "./acceptance.ts";
import { matchesCandidateHook, matchesNativeQuestions } from "./correlation.ts";
import { normalizeClaudeQuestionText } from "./rows.ts";
import { parseClaudeQuestionScreen, readTabbedClaudeQuestionPanel } from "./screen.ts";
import type { QuestionTurnHistory } from "./turn-end.ts";

export type Candidate = {
  readonly nativeKey: string;
  readonly toolUseId: string | undefined;
  promptId: QuestionPromptId;
  readonly oversizedPromptDigest: string | undefined;
  readonly isSubmissionGenerationCurrent: (() => boolean) | undefined;
  sawPermissionRequest: boolean;
  transcriptPath: string | undefined;
  readonly questions: readonly QuestionDefinition[];
  /**
   * Set at Elwood's first guarded write and kept until native closure. From then on composer
   * repaints cannot release the questionnaire, and its completion must report these values.
   */
  expectedAnswers: ClaudeExpectedAnswers | undefined;
  publishable: boolean;
  seenChrome: boolean;
  /** Absolute monotonic milliseconds from `performance.now()` when input becomes ready. */
  inputReadyAtMs: number | undefined;
  readonly requiresExactQuestionMatch: boolean;
};
function createCandidate(
  nativeKey: string,
  questions: AskUserQuestionInput["questions"],
  lastNativeQuestions: readonly QuestionDefinition[] | undefined,
  hook: Readonly<Record<string, unknown>>,
  rawPromptId: string | undefined,
  isSubmissionGenerationCurrent: (() => boolean) | undefined,
): Candidate {
  return {
    nativeKey,
    toolUseId: claudeIdentifier(hook["tool_use_id"]),
    promptId: boundedQuestionPromptId(rawPromptId),
    oversizedPromptDigest:
      rawPromptId !== undefined && boundedQuestionPromptId(rawPromptId) === null
        ? digestPrompt(rawPromptId)
        : undefined,
    isSubmissionGenerationCurrent,
    sawPermissionRequest: hook["hook_event_name"] === "PermissionRequest",
    transcriptPath: claudeIdentifier(hook["transcript_path"]),
    expectedAnswers: undefined,
    publishable: true,
    seenChrome: false,
    inputReadyAtMs: undefined,
    requiresExactQuestionMatch:
      lastNativeQuestions !== undefined && !matchesNativeQuestions(questions, lastNativeQuestions),
    questions: questions.map((question) => ({
      prompt: question.question,
      header: question.header,
      options: question.options.map((option) => ({ ...option })),
      selection: question.multiSelect ? "multiple" : "single",
      textMode: question.multiSelect ? "none" : "alternative",
      supportsSecretInput: false,
    })),
  };
}
/** Bind repeated request hooks only within the physical submission that owns them. */
export function candidateForRequestHook(
  hook: Readonly<Record<string, unknown>>,
  questions: AskUserQuestionInput["questions"],
  candidates: ReadonlyMap<string, Candidate>,
  registry: QuestionRegistry,
  lastNativeQuestions: readonly QuestionDefinition[] | undefined,
  turns: QuestionTurnHistory,
  bind?: (candidate: Candidate) => void,
): Candidate | undefined {
  const toolUseId = claudeIdentifier(hook["tool_use_id"]);
  const rawPromptId = claudePromptId(hook["prompt_id"]) ?? turns.activePromptId();
  const promptId = boundedQuestionPromptId(rawPromptId);
  const mirrors: Candidate[] = [];
  for (const candidate of candidates.values()) {
    if (
      candidate.isSubmissionGenerationCurrent?.() !== false &&
      questionPromptIdsCompatible(candidate.promptId, promptId) &&
      matchesCandidateHook(candidate, questions, toolUseId, hook["hook_event_name"])
    ) {
      bind?.(candidate);
      mirrors.push(candidate);
    }
  }
  if (mirrors.length > 0) {
    const exact =
      toolUseId === undefined ? undefined : mirrors.find((c) => c.nativeKey === toolUseId);
    const target = exact ?? (mirrors.length === 1 ? mirrors[0] : undefined);
    if (target) enrichOpeningMirror(target, hook, promptId);
    return target ?? mirrors[0];
  }
  const key = toolUseId ?? JSON.stringify(questions);
  const occupant = candidates.get(key);
  // A metadata mirror cannot release an uncertain native answer reservation.
  if (occupant && (occupant.expectedAnswers !== undefined || registry.isRetired(key)))
    return undefined;
  const candidate = createCandidate(
    key,
    questions,
    lastNativeQuestions,
    hook,
    rawPromptId,
    turns.captureSubmissionGeneration(),
  );
  bind?.(candidate);
  return candidate;
}

function enrichOpeningMirror(
  candidate: Candidate,
  hook: Readonly<Record<string, unknown>>,
  promptId: QuestionPromptId,
): void {
  candidate.promptId ??= promptId;
  candidate.transcriptPath ??= claudeIdentifier(hook["transcript_path"]);
  candidate.sawPermissionRequest ||= hook["hook_event_name"] === "PermissionRequest";
}

/** Loose unsupported choice rows may establish chrome, while publication needs a complete parse. */
export function candidatePanel(frame: QuestionFrame, candidate: Candidate, held: boolean) {
  const screen = parseClaudeQuestionScreen(frame, candidate.questions);
  const matchesCompleteQuestion = screen?.kind === "question";
  const matchesNativePanel =
    held &&
    (matchesCompleteQuestion ||
      (!candidate.requiresExactQuestionMatch &&
        matchesCandidateChrome(frame, candidate.questions)));
  return { candidate, screen, matchesNativePanel };
}
function matchesCandidateChrome(
  frame: QuestionFrame,
  questions: readonly QuestionDefinition[],
): boolean {
  const panel = readTabbedClaudeQuestionPanel(frame, questions);
  return (
    panel !== undefined &&
    questions.some((question) => normalizeClaudeQuestionText(question.prompt) === panel.prompt)
  );
}

export function isLiveEmptyComposer(frame: QuestionFrame): boolean {
  return (
    frame.cursorVisible === true &&
    frame.cursorX === claudeComposerInputColumn &&
    claudeEmptyInputRows(frame.lines, frame.cursorRow)
  );
}

/** A permission-backed call with a watched transcript has its own native completion. */
export function composerClosesCandidate(candidate: Candidate): boolean {
  const nativeResultExpected =
    candidate.publishable &&
    candidate.sawPermissionRequest &&
    candidate.toolUseId !== undefined &&
    candidate.transcriptPath !== undefined;
  return !nativeResultExpected && candidate.expectedAnswers === undefined && candidate.seenChrome;
}

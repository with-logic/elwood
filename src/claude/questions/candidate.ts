/** Preserve independent Claude native question identities and matching evidence (PRD §5.10). */
import { randomUUID } from "node:crypto";
import type { QuestionFrame } from "../../core/questions/adapter.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type { QuestionDefinition } from "../../core/questions/types.ts";
import { claudeComposerInputColumn } from "../composer/cursor.ts";
import { claudeEmptyInputRows } from "../composer/empty-input.ts";
import { claudePromptId, claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import type { ClaudeExpectedAnswers } from "./acceptance.ts";
import { matchesNativeQuestions } from "./correlation.ts";
import { normalizeClaudeQuestionText } from "./rows.ts";
import { parseClaudeQuestionScreen, readTabbedClaudeQuestionPanel } from "./screen.ts";

export type Candidate = {
  readonly nativeKey: string;
  /** Captures the physical submission at first observation. False after a later submission. */
  readonly isSubmissionGenerationCurrent: (() => boolean) | undefined;
  promptId: string | undefined;
  /** PreToolUse identifies the transcript call even when permission arrived first. */
  preToolUseId: string | undefined;
  permissionRequestToolUseId: string | undefined;
  sawPreToolUse: boolean;
  sawPermissionRequest: boolean;
  pendingHooks: number;
  readonly questions: readonly QuestionDefinition[];
  /**
   * Set at Elwood's first guarded write and kept until native closure. From then on composer
   * repaints cannot release the questionnaire, and its completion must report these values.
   */
  expectedAnswers: ClaudeExpectedAnswers | undefined;
  confirmedByPermission: boolean;
  publishable: boolean;
  seenChrome: boolean;
  /** Absolute monotonic milliseconds from `performance.now()` when input becomes ready. */
  inputReadyAtMs: number | undefined;
  readonly requiresExactQuestionMatch: boolean;
};
/** Reusing native metadata must preserve separate turns and uncertain answer reservations. */
export function availableCandidateKey(
  key: string,
  promptId: string | undefined,
  occupant: Candidate | undefined,
  registry: QuestionRegistry,
): string | undefined {
  if (!occupant) return key;
  if (!claudePromptIdsCompatible(occupant.promptId, promptId)) return randomUUID();
  return occupant.expectedAnswers !== undefined || registry.isRetired(key) ? undefined : key;
}
export function createCandidate(
  nativeKey: string,
  questions: AskUserQuestionInput["questions"],
  lastNativeQuestions: readonly QuestionDefinition[] | undefined,
  promptId?: unknown,
  isSubmissionGenerationCurrent?: () => boolean,
): Candidate {
  return {
    nativeKey,
    isSubmissionGenerationCurrent,
    promptId: claudePromptId(promptId),
    preToolUseId: undefined,
    permissionRequestToolUseId: undefined,
    sawPreToolUse: false,
    sawPermissionRequest: false,
    pendingHooks: 0,
    expectedAnswers: undefined,
    confirmedByPermission: false,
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
/** Loose unsupported choice rows may establish chrome, while publication needs a complete parse. */
export function candidatePanel(frame: QuestionFrame, candidate: Candidate, held: boolean) {
  const screen = held ? parseClaudeQuestionScreen(frame, candidate.questions) : undefined;
  const matchesCompleteQuestion = screen?.kind === "question";
  const matchesNativePanel =
    matchesCompleteQuestion ||
    (held &&
      !candidate.requiresExactQuestionMatch &&
      matchesCandidateChrome(frame, candidate.questions));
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

/** Only a screen-owned question may retire on a composer repaint. */
export function composerClosesCandidate(candidate: Candidate): boolean {
  return (
    !candidate.confirmedByPermission &&
    candidate.expectedAnswers === undefined &&
    candidate.seenChrome
  );
}

/** Preserve independent Claude native question identities and matching evidence (PRD §5.10). */
import type { QuestionFrame } from "../../core/questions/adapter.ts";
import type { QuestionDefinition } from "../../core/questions/types.ts";
import { claudeComposerInputColumn } from "../composer/cursor.ts";
import { claudeEmptyInputRows } from "../composer/empty-input.ts";
import { claudeDialogInputGraceMs } from "../dialog-input-grace.ts";
import type { QuestionPromptId } from "../hooks/prompt-id.ts";
import type { AskUserQuestionInput } from "../hooks/tool-types.ts";
import type { ClaudeExpectedAnswers } from "./acceptance.ts";
import { matchesNativeQuestions } from "./correlation.ts";
import { normalizeClaudeQuestionText } from "./rows.ts";
import { parseClaudeQuestionScreen, readTabbedClaudeQuestionPanel } from "./screen.ts";
import { closingFromStop } from "./stop-closure.ts";
import type { QuestionHookOwner } from "./turn-end.ts";

export type Candidate = {
  readonly nativeKey: string;
  toolUseId: string | undefined;
  promptId: QuestionPromptId;
  readonly oversizedPromptDigest: string | undefined;
  readonly isSubmissionGenerationCurrent: (() => boolean) | undefined;
  transcriptPath: string | undefined;
  sawPermissionRequest: boolean;
  sawPreToolUse: boolean;
  /** Caller hook invocations bound to this generation and still awaiting their decision. */
  pendingHooks: number;
  retainedBytes: number;
  readonly questions: readonly QuestionDefinition[];
  /**
   * Set at Elwood's first guarded write and kept until native closure. From then on composer
   * repaints cannot release the questionnaire, and its completion must report these values.
   */
  expectedAnswers: ClaudeExpectedAnswers | undefined;
  confirmedByPermission: boolean;
  requiresPickerAfterAmbiguity: boolean;
  publishable: boolean;
  seenChrome: boolean;
  /** Absolute monotonic milliseconds from `performance.now()` when input becomes ready. */
  inputReadyAtMs: number | undefined;
  readonly requiresExactQuestionMatch: boolean;
};
export function createCandidate(
  nativeKey: string,
  questions: AskUserQuestionInput["questions"],
  lastNativeQuestions: readonly QuestionDefinition[] | undefined,
  owner?: QuestionHookOwner & { readonly oversizedPromptDigest: string | undefined },
): Candidate {
  return {
    nativeKey,
    toolUseId: undefined,
    promptId: owner ? owner.promptId : undefined,
    oversizedPromptDigest: owner?.oversizedPromptDigest,
    isSubmissionGenerationCurrent: owner?.isSubmissionGenerationCurrent,
    transcriptPath: undefined,
    sawPermissionRequest: false,
    sawPreToolUse: false,
    pendingHooks: 0,
    retainedBytes: 0,
    expectedAnswers: undefined,
    confirmedByPermission: false,
    requiresPickerAfterAmbiguity: false,
    publishable: true,
    seenChrome: false,
    inputReadyAtMs: undefined,
    requiresExactQuestionMatch:
      lastNativeQuestions !== undefined && !matchesNativeQuestions(questions, lastNativeQuestions),
    questions: questions.map((question) => ({
      prompt: question.question,
      header: question.header,
      options: question.options.map((option) => ({
        label: option.label,
        ...(option.description === undefined ? {} : { description: option.description }),
      })),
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

/** A fresh permission-owned question may be announced before its first complete picker. */
export function canPublishPermissionRequest(candidate: Candidate): boolean {
  const permissionSettled = candidate.confirmedByPermission && candidate.pendingHooks === 0;
  const stillOpen = !closingFromStop.has(candidate);
  return permissionSettled && stillOpen && !candidate.requiresPickerAfterAmbiguity;
}

/** A complete native picker starts the input grace period and identifies the rendered questions. */
export function confirmQuestionPicker(candidate: Candidate): readonly QuestionDefinition[] {
  candidate.seenChrome = true;
  candidate.inputReadyAtMs ??= performance.now() + claudeDialogInputGraceMs;
  return candidate.questions;
}

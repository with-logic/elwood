/** Select the native question generations a Claude turn-ending signal can retire (PRD §5.10). */
import { runEach } from "../../core/contained.ts";
import { claudePromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { Candidate } from "./candidate.ts";

export type QuestionTurnClosureReason = "cancelled" | "unavailable";
export type QuestionTurnSource = {
  activePromptId(): string | undefined;
  captureSubmission(): () => boolean;
};
type CapturedQuestionTurn = { finish(): void; isCurrent(): boolean };

const maxPromptIds = 1_024;
const maxPromptIdLength = 1_024;

/** Keep ownership evidence after questions retire, when their ending hooks can still arrive. */
export class QuestionTurnHistory {
  private first:
    | { promptId: string | undefined; isSubmissionGenerationCurrent: (() => boolean) | undefined }
    | undefined;
  private anonymousEndingAmbiguous = false;
  private currentGeneration: (() => boolean) | undefined;
  private readonly promptGenerations = new Map<string, (() => boolean) | "reused">();

  readonly source: QuestionTurnSource | undefined;
  constructor(source?: QuestionTurnSource) {
    this.source = source;
  }

  /** Share a single identity among all hooks and candidates born in one physical generation. */
  captureSubmission(): (() => boolean) | undefined {
    if (!this.currentGeneration?.()) this.currentGeneration = this.source?.captureSubmission();
    return this.currentGeneration;
  }

  observe(
    promptId: string | undefined,
    isSubmissionGenerationCurrent: (() => boolean) | undefined,
    submitted = false,
  ): void {
    if (promptId !== undefined && promptId.length > maxPromptIdLength) {
      this.anonymousEndingAmbiguous = true;
      return;
    }
    if (promptId !== undefined && isSubmissionGenerationCurrent) {
      const previous = this.promptGenerations.get(promptId);
      if (previous !== undefined && previous !== isSubmissionGenerationCurrent)
        this.promptGenerations.set(promptId, "reused");
      else if (this.promptGenerations.size < maxPromptIds)
        this.promptGenerations.set(promptId, isSubmissionGenerationCurrent);
    }
    if (this.first) {
      this.anonymousEndingAmbiguous ||=
        submitted || !claudePromptIdsCompatible(this.first.promptId, promptId);
      this.first.promptId ??= promptId;
    } else this.first = { promptId, isSubmissionGenerationCurrent };
  }

  notePromptSubmit(promptId: string | undefined): void {
    this.observe(promptId, this.captureSubmission(), true);
  }

  /** Capture exact question identities before caller callbacks. Recheck the native turn before
   * releasing status and never let an observer close a replacement through a stale snapshot. */
  capture(
    live: ReadonlyMap<string, Candidate>,
    promptId: string | undefined,
    close: (candidate: Candidate) => void,
  ): CapturedQuestionTurn {
    const candidates = [...live.values()];
    const held = candidatesForTurnEnd(candidates, promptId, this.source?.activePromptId(), this);
    return {
      isCurrent: () =>
        candidates.length === 0 ||
        (held.length > 0 && held.every((candidate) => this.ownsCurrentTurn(candidate))),
      finish: () => {
        // A later hook may repeat this ending even when neither turn supplied a prompt ID.
        this.anonymousEndingAmbiguous = true;
        runEach(
          ...held.map((candidate) => () => {
            if (live.get(candidate.nativeKey) === candidate) close(candidate);
          }),
        );
      },
    };
  }

  ownsCurrentTurn(candidate: Candidate): boolean {
    return questionBelongsToCurrentTurn(candidate, this.source?.activePromptId());
  }

  canOwnIdentifiedEnding(promptId: string): boolean {
    // Never evict old owners. New IDs beyond the history bound need tool or idle evidence.
    return !this.source || typeof this.promptGenerations.get(promptId) === "function";
  }

  canOwnAnonymousEnding(): boolean {
    return (
      !this.anonymousEndingAmbiguous && this.first?.isSubmissionGenerationCurrent?.() !== false
    );
  }
}

function questionBelongsToCurrentTurn(candidate: Candidate, activePromptId: string | undefined) {
  return (
    candidate.isSubmissionGenerationCurrent?.() !== false &&
    (activePromptId === undefined || activePromptId === candidate.promptId)
  );
}

/** An asynchronous ID-less ending cannot distinguish overlapping turns. */
function candidatesForTurnEnd(
  candidates: readonly Candidate[],
  promptId: string | undefined,
  activePromptId: string | undefined,
  history: QuestionTurnHistory,
): readonly Candidate[] {
  if (promptId !== undefined) {
    if (!history.canOwnIdentifiedEnding(promptId)) return [];
    return candidates.filter((candidate) => candidate.promptId === promptId);
  }
  const current = candidates.filter((candidate) =>
    questionBelongsToCurrentTurn(candidate, activePromptId),
  );
  if (current.length !== candidates.length) return [];
  if (!history.canOwnAnonymousEnding()) return [];
  if (current.length <= 1) return current;
  const owner = current[0]!.promptId;
  return owner !== undefined && current.every((candidate) => candidate.promptId === owner)
    ? current
    : [];
}

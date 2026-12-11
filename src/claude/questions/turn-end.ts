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

/** Retain the first observed generation after its questions close. A later ID-less hook
 * could still belong to it, even when only a successor's candidate remains. */
export class QuestionTurnHistory {
  private first:
    | { promptId: string | undefined; sameSubmission: (() => boolean) | undefined }
    | undefined;
  private anonymousEndingAmbiguous = false;

  readonly source: QuestionTurnSource | undefined;
  constructor(source?: QuestionTurnSource) {
    this.source = source;
  }

  observe(
    promptId: string | undefined,
    sameSubmission: (() => boolean) | undefined,
    submitted = false,
  ): void {
    if (this.first) {
      this.anonymousEndingAmbiguous ||=
        submitted || !claudePromptIdsCompatible(this.first.promptId, promptId);
      this.first.promptId ??= promptId;
    } else this.first = { promptId, sameSubmission };
  }

  notePromptSubmit(promptId: string | undefined): void {
    this.observe(promptId, this.source?.captureSubmission(), true);
  }

  /** Capture exact question identities before caller callbacks. Recheck the native turn before
   * releasing status and never let an observer close a replacement through a stale snapshot. */
  capture(
    live: ReadonlyMap<string, Candidate>,
    promptId: string | undefined,
    reason: QuestionTurnClosureReason,
    close: (candidate: Candidate) => void,
  ): CapturedQuestionTurn {
    const candidates = [...live.values()];
    const held = candidatesForTurnEnd(
      candidates,
      promptId,
      this.source?.activePromptId(),
      reason === "cancelled",
      this,
    );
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

  canOwnAnonymousEnding(): boolean {
    return !this.anonymousEndingAmbiguous && this.first?.sameSubmission?.() !== false;
  }
}

function questionBelongsToCurrentTurn(candidate: Candidate, activePromptId: string | undefined) {
  return (
    candidate.sameSubmission?.() !== false &&
    (activePromptId === undefined || activePromptId === candidate.promptId)
  );
}

/** An asynchronous ID-less hook cannot distinguish overlapping turns. A fresh interrupt edge
 * belongs to the current rendered turn and can use its authenticated prompt ID, when known. */
function candidatesForTurnEnd(
  candidates: readonly Candidate[],
  promptId: string | undefined,
  activePromptId: string | undefined,
  renderedInterrupt: boolean,
  history: QuestionTurnHistory,
): readonly Candidate[] {
  if (promptId !== undefined) {
    const matches = candidates.filter((candidate) => candidate.promptId === promptId);
    // A prompt ID reused across physical submissions cannot identify which generation ended.
    if (matches.length > 1 && matches.some((candidate) => candidate.sameSubmission?.() === false))
      return [];
    return matches;
  }
  const current = candidates.filter((candidate) =>
    questionBelongsToCurrentTurn(candidate, activePromptId),
  );
  if (renderedInterrupt && activePromptId !== undefined) return current;
  if (current.length !== candidates.length) return [];
  if (!(renderedInterrupt || history.canOwnAnonymousEnding())) return [];
  if (current.length <= 1) return current;
  const owner = current[0]!.promptId;
  return owner !== undefined && current.every((candidate) => candidate.promptId === owner)
    ? current
    : [];
}

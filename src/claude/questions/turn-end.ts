/** Select the native question generations a Claude turn-ending signal can retire (PRD §5.10). */
import { runEach } from "../../core/contained.ts";
import type { Candidate } from "./candidate.ts";

export type TurnEndReason = "cancelled" | "unavailable";
export type QuestionTurnSource = {
  activePromptId(): string | undefined;
  captureSubmission(): () => boolean;
};
type CapturedQuestionTurn = { finish(): void; isCurrent(): boolean };

export function questionBelongsToCurrentTurn(
  candidate: Candidate,
  activePromptId: string | undefined,
) {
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
  if (current.length <= 1) return current;
  const owner = current[0]!.promptId;
  return owner !== undefined && current.every((candidate) => candidate.promptId === owner)
    ? current
    : [];
}

/** Capture exact question identities before caller callbacks. Recheck the native turn before
 * releasing status and never let an observer close a replacement through a stale snapshot. */
export function captureQuestionTurnEnd(
  live: ReadonlyMap<string, Candidate>,
  turns: QuestionTurnSource | undefined,
  promptId: string | undefined,
  reason: TurnEndReason,
  close: (candidate: Candidate) => void,
): CapturedQuestionTurn {
  const candidates = [...live.values()];
  const held = candidatesForTurnEnd(
    candidates,
    promptId,
    turns?.activePromptId(),
    reason === "cancelled",
  );
  return {
    isCurrent: () =>
      candidates.length === 0 ||
      (held.length > 0 &&
        held.every((candidate) =>
          questionBelongsToCurrentTurn(candidate, turns?.activePromptId()),
        )),
    finish: () =>
      runEach(
        ...held.map((candidate) => () => {
          if (live.get(candidate.nativeKey) === candidate) close(candidate);
        }),
      ),
  };
}

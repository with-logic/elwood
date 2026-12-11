/** Freeze Claude question ownership before turn-ending observers can reenter (PRD §5.10). */
import { runEach } from "../../core/contained.ts";
import type { Candidate } from "./candidate.ts";
import { closingFromStop } from "./stop-closure.ts";
import type { QuestionHookOwner } from "./turn-end.ts";

type CaptureOptions = {
  readonly promptId: string | undefined;
  readonly activePromptId: () => string | undefined;
  readonly identifiedOwner: ((owner: QuestionHookOwner) => boolean) | undefined;
  readonly anonymousEndingOwned: boolean;
  readonly beforeClose: () => void;
  readonly close: (candidate: Candidate) => void;
};

function markClosing(candidates: readonly Candidate[]): () => void {
  for (const candidate of candidates)
    closingFromStop.set(candidate, (closingFromStop.get(candidate) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const candidate of candidates) {
      const remaining = closingFromStop.get(candidate)! - 1;
      if (remaining > 0) closingFromStop.set(candidate, remaining);
      else closingFromStop.delete(candidate);
    }
  };
}

type CapturedQuestionTurn = {
  hasCandidates: boolean;
  owns(candidate: Candidate): boolean;
  ownsHookOwner(owner: QuestionHookOwner): boolean;
  startClosing(): () => void;
  finish(): void;
  isCurrent(): boolean;
};

export function captureQuestionTurn(
  live: ReadonlyMap<string, Candidate>,
  options: CaptureOptions,
): CapturedQuestionTurn {
  const activePromptId = options.activePromptId();
  const candidates = [...live.values()];
  const held = candidatesForTurnEnd(candidates, activePromptId, options);
  const capturedOwners = new Set(held);
  const liveOwner = (candidate: Candidate) => live.get(candidate.nativeKey) === candidate;
  let unmarkClosing: (() => void) | undefined;
  return {
    hasCandidates: candidates.length > 0,
    owns: (candidate) => capturedOwners.has(candidate),
    ownsHookOwner: (owner) =>
      options.promptId === undefined
        ? options.anonymousEndingOwned &&
          held.length === candidates.length &&
          (owner.promptId !== undefined || owner.isSubmissionGenerationCurrent !== undefined) &&
          belongsToCurrentTurn(owner, activePromptId)
        : options.identifiedOwner?.(owner) === true,
    startClosing: () => (unmarkClosing ??= markClosing(held.filter(liveOwner))),
    isCurrent: () =>
      [...live.values()].every((candidate) => capturedOwners.has(candidate)) &&
      (candidates.length === 0 ||
        (held.length > 0 &&
          held.every((candidate) => belongsToCurrentTurn(candidate, options.activePromptId())))),
    finish: () => {
      options.beforeClose();
      try {
        runEach(
          ...held.map((candidate) => () => {
            if (liveOwner(candidate)) options.close(candidate);
          }),
        );
      } finally {
        unmarkClosing?.();
      }
    },
  };
}

export function sameHookOwner(left: QuestionHookOwner, right: QuestionHookOwner): boolean {
  return (
    left.promptId !== null &&
    left.promptId === right.promptId &&
    left.isSubmissionGenerationCurrent === right.isSubmissionGenerationCurrent
  );
}

/** A null owner ID (oversized) or a superseded submission always rules out ownership.
 * A known active ID must match the owner's ID. An omitted active ID skips that comparison. */
export function belongsToCurrentTurn(owner: QuestionHookOwner, activePromptId: string | undefined) {
  return (
    owner.promptId !== null &&
    owner.isSubmissionGenerationCurrent?.() !== false &&
    (activePromptId === undefined || activePromptId === owner.promptId)
  );
}

function candidatesForTurnEnd(
  candidates: readonly Candidate[],
  activePromptId: string | undefined,
  { promptId, identifiedOwner, anonymousEndingOwned }: CaptureOptions,
): readonly Candidate[] {
  if (promptId !== undefined) {
    return identifiedOwner ? candidates.filter(identifiedOwner) : [];
  }
  if (!anonymousEndingOwned) return [];
  const current = candidates.filter((candidate) => belongsToCurrentTurn(candidate, activePromptId));
  if (current.length !== candidates.length) return [];
  if (current.length <= 1) return current;
  const owner = current[0]!.promptId;
  return owner !== undefined && current.every((candidate) => candidate.promptId === owner)
    ? current
    : [];
}

/** Select the native question generations a Claude turn-ending signal can retire (PRD §5.10). */
import { runEach } from "../../core/contained.ts";
import { claudePromptIdsCompatible, maxQuestionPromptIdCodeUnits } from "../hooks/prompt-id.ts";
import type { Candidate } from "./candidate.ts";

export type QuestionTurnSource = {
  activePromptId(): string | undefined;
  captureSubmissionGeneration(): () => boolean;
};
type CapturedQuestionTurn = { readonly hasCandidates: boolean; finish(): void; isCurrent(): boolean };

const maxPromptIds = 1_024;
type Generation = () => boolean;
type ObservationKind = "question" | "main" | "same_turn_guidance";
type PromptOwner = Generation | { readonly provisional: Generation } | "reused";

/** A question observed across Enter stays ambiguous until guidance confirms that physical
 * generation. A main submission or a second unresolved generation makes the reuse permanent. */
function observedOwner(
  previous: PromptOwner | undefined,
  generation: Generation,
  kind: ObservationKind,
): PromptOwner {
  if (previous === undefined || previous === generation) return generation;
  if (previous === "reused" || kind === "main") return "reused";
  if (typeof previous !== "function") {
    if (previous.provisional !== generation) return "reused";
    return kind === "same_turn_guidance" ? generation : previous;
  }
  return kind === "same_turn_guidance" ? generation : { provisional: generation };
}

/** Keep ownership evidence after questions retire, when their ending hooks can still arrive. */
export class QuestionTurnHistory {
  private anonymousEndingAnchor:
    | { promptId: string | undefined; isSubmissionGenerationCurrent: (() => boolean) | undefined }
    | undefined;
  private anonymousEndingAmbiguous = false;
  private currentGeneration: (() => boolean) | undefined;
  private readonly promptGenerations = new Map<string, PromptOwner>();
  private authenticatedPrompt: { id: string | undefined; generation: Generation } | undefined;

  private readonly source: QuestionTurnSource | undefined;
  constructor(source?: QuestionTurnSource) {
    this.source = source;
  }

  activePromptId(): string | undefined {
    return this.authenticatedPrompt?.generation()
      ? this.authenticatedPrompt.id
      : this.source?.activePromptId();
  }

  /** Share a single identity among all hooks and candidates born in one physical generation. */
  captureSubmissionGeneration(): (() => boolean) | undefined {
    if (this.source && !this.currentGeneration?.()) {
      const physicalGenerationCurrent = this.source.captureSubmissionGeneration();
      const current = (): boolean =>
        this.currentGeneration === current && physicalGenerationCurrent();
      this.currentGeneration = current;
    }
    return this.currentGeneration;
  }

  observeCandidate(candidate: Candidate): void {
    this.observe(candidate.promptId, candidate.isSubmissionGenerationCurrent, "question");
  }

  /** A main submit can come from raw input without a queue-managed Enter. Only verified guidance
   * can share the previous prompt owner across a new physical submission. */
  notePromptSubmit(
    promptId: string | undefined,
    kind: "main" | "same_turn_guidance" = "main",
  ): void {
    if (kind === "main") this.currentGeneration = undefined;
    const generation = this.captureSubmissionGeneration();
    if (generation) {
      const id =
        promptId !== undefined && promptId.length > maxQuestionPromptIdCodeUnits
          ? undefined
          : promptId;
      this.authenticatedPrompt = { id, generation };
    }
    this.observe(promptId, generation, kind);
  }

  /** Record the generation when the tool appeared or the authenticated submit arrived. */
  private observe(
    promptId: string | undefined,
    isSubmissionGenerationCurrent: (() => boolean) | undefined,
    kind: ObservationKind,
  ): void {
    if (promptId !== undefined && promptId.length > maxQuestionPromptIdCodeUnits) {
      this.anonymousEndingAmbiguous = true;
      return;
    }
    if (promptId !== undefined && isSubmissionGenerationCurrent) {
      const previous = this.promptGenerations.get(promptId);
      if (previous !== undefined || this.promptGenerations.size < maxPromptIds) {
        this.promptGenerations.set(
          promptId,
          observedOwner(previous, isSubmissionGenerationCurrent, kind),
        );
      }
    }
    if (this.anonymousEndingAnchor) {
      this.anonymousEndingAmbiguous ||=
        kind !== "question" ||
        !claudePromptIdsCompatible(this.anonymousEndingAnchor.promptId, promptId);
      this.anonymousEndingAnchor.promptId ??= promptId;
    } else this.anonymousEndingAnchor = { promptId, isSubmissionGenerationCurrent };
  }

  /** Capture exact question identities before caller callbacks. Recheck the native turn before
   * releasing status and never let an observer close a replacement through a stale snapshot. */
  capture(
    live: ReadonlyMap<string, Candidate>,
    promptId: string | undefined,
    close: (candidate: Candidate) => void,
  ): CapturedQuestionTurn {
    const authenticated = this.authenticatedPrompt;
    const endsAuthenticatedPrompt =
      promptId === undefined
        ? this.canOwnAnonymousEnding()
        : promptId === authenticated?.id && this.canOwnIdentifiedEnding(promptId);
    const candidates = [...live.values()];
    const held = candidatesForTurnEnd(candidates, promptId, this.activePromptId(), this);
    const capturedOwners = new Set(held);
    return {
      hasCandidates: candidates.length > 0,
      isCurrent: () =>
        [...live.values()].every((candidate) => capturedOwners.has(candidate)) &&
        (candidates.length === 0 ||
          (held.length > 0 && held.every((candidate) => this.ownsCurrentTurn(candidate)))),
      finish: () => {
        if (endsAuthenticatedPrompt && this.authenticatedPrompt === authenticated) {
          this.authenticatedPrompt = undefined;
        }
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

  private ownsCurrentTurn(candidate: Candidate): boolean {
    return questionBelongsToCurrentTurn(candidate, this.activePromptId());
  }

  canOwnIdentifiedEnding(promptId: string): boolean {
    // Never evict old owners. New IDs beyond the history bound need a correlated tool result.
    return !this.source || typeof this.promptGenerations.get(promptId) === "function";
  }

  canOwnAnonymousEnding(): boolean {
    return (
      !this.anonymousEndingAmbiguous &&
      this.anonymousEndingAnchor?.isSubmissionGenerationCurrent?.() !== false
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

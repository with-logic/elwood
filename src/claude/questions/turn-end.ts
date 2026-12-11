/** Select the native question generations a Claude turn-ending signal can retire (PRD §5.10). */
import {
  boundedQuestionPromptId,
  claudePromptId,
  type QuestionPromptId,
  questionPromptIdsCompatible,
} from "../hooks/prompt-id.ts";
import type { Candidate } from "./candidate.ts";
import { captureQuestionTurn } from "./turn-capture.ts";

export type QuestionTurnSource = {
  activePromptId(): string | undefined;
  captureSubmissionGeneration(): () => boolean;
};
export type QuestionHookOwner = {
  readonly promptId: QuestionPromptId;
  readonly isSubmissionGenerationCurrent: (() => boolean) | undefined;
};
// Keep earlier owners so a late ending cannot claim a reused ID after eviction.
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
  if (
    previous === "reused" ||
    (typeof previous !== "function" && previous.provisional !== generation)
  )
    return "reused";
  switch (kind) {
    case "main":
      return "reused";
    case "same_turn_guidance":
      return generation;
    case "question":
      return typeof previous === "function" ? { provisional: generation } : previous;
  }
}

/** Keep ownership evidence after questions retire, when their ending hooks can still arrive. */
export class QuestionTurnHistory {
  private anonymousEndingAnchor:
    | { promptId: string | undefined; isSubmissionGenerationCurrent: Generation | undefined }
    | undefined;
  private anonymousEndingAmbiguous = false;
  private logicalSubmission = 0;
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

  /** Logical submissions can replace each other without a queue-backed Enter. */
  captureLogicalSubmission(): () => boolean {
    const generation = this.logicalSubmission;
    return () => generation === this.logicalSubmission;
  }

  observeCandidate(candidate: Candidate): void {
    this.observe(candidate.promptId, candidate.isSubmissionGenerationCurrent, "question");
  }

  captureHookOwner(rawPromptId: unknown): QuestionHookOwner {
    const promptId = boundedQuestionPromptId(claudePromptId(rawPromptId) ?? this.activePromptId());
    const generation = this.captureSubmissionGeneration();
    this.observe(promptId, generation, "question");
    return { promptId, isSubmissionGenerationCurrent: generation };
  }

  /** A main submit can come from raw input without a queue-managed Enter. Only verified guidance
   * can share the previous prompt owner across a new physical submission. */
  notePromptSubmit(
    promptId: string | undefined,
    kind: "main" | "same_turn_guidance" = "main",
  ): void {
    if (kind === "main") {
      this.logicalSubmission += 1;
      this.currentGeneration = undefined;
    }
    const generation = this.captureSubmissionGeneration();
    const id = boundedQuestionPromptId(promptId);
    if (generation) this.authenticatedPrompt = { id: id ?? undefined, generation };
    this.observe(id, generation, kind);
  }

  /** Record the generation when the tool appeared or the authenticated submit arrived. */
  private observe(
    promptId: QuestionPromptId,
    isSubmissionGenerationCurrent: Generation | undefined,
    kind: ObservationKind,
  ): void {
    if (promptId === null) {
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
        !questionPromptIdsCompatible(this.anonymousEndingAnchor.promptId, promptId);
      this.anonymousEndingAnchor.promptId ??= promptId;
    } else this.anonymousEndingAnchor = { promptId, isSubmissionGenerationCurrent };
  }

  /** Capture exact question identities before caller callbacks. Recheck the native turn before
   * releasing status and never let an observer close a replacement through a stale snapshot. */
  capture(
    live: ReadonlyMap<string, Candidate>,
    promptId: string | undefined,
    close: (candidate: Candidate) => void,
  ) {
    const authenticated = this.authenticatedPrompt;
    const identifiedOwner = this.captureIdentifiedOwner(promptId);
    const anonymousEndingOwned = promptId === undefined && this.canOwnAnonymousEnding();
    const endsAuthenticatedPrompt =
      anonymousEndingOwned || (identifiedOwner !== undefined && promptId === authenticated?.id);
    return captureQuestionTurn(live, {
      promptId,
      activePromptId: () => this.activePromptId(),
      identifiedOwner,
      anonymousEndingOwned,
      beforeClose: () => {
        if (endsAuthenticatedPrompt && this.authenticatedPrompt === authenticated)
          this.authenticatedPrompt = undefined;
        // A later hook can repeat this ending without a prompt ID.
        this.anonymousEndingAmbiguous = true;
      },
      close,
    });
  }

  private captureIdentifiedOwner(promptId: string | undefined) {
    if (promptId === undefined || !this.canOwnIdentifiedEnding(promptId)) return undefined;
    const generation = this.promptGenerations.get(promptId);
    return (owner: QuestionHookOwner) =>
      owner.promptId === promptId &&
      (!this.source || owner.isSubmissionGenerationCurrent === generation);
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

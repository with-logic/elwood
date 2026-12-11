/** Consume each visible native pending occurrence once, without answer text (PRD §4). */
import type { QuestionFrame } from "../../core/questions/adapter.ts";
import type { Candidate, CodexQuestionCandidates } from "./candidates.ts";
import { matchesQuestion, type QuestionView } from "./frame.ts";
import { nativePendingPanel, type PendingPanel } from "./native-pending.ts";

/** An incomplete view cannot distinguish a shorter title from the start of another one. */
function prefixesAcceptedTitle(prompt: string, state: CodexQuestionCandidates): boolean {
  for (const candidate of state.candidates.values()) {
    if (!candidate.accepted) continue;
    const title = candidate.questions[0].definition.prompt;
    if (title !== prompt && title.startsWith(prompt)) return true;
  }
  return false;
}

/** Counts before the native boundary is painted are lower bounds; keep the last snapshot if
 * a known item vanished or its title is still painting. The map stays bounded by one frame. */
function occurrenceCounts(
  panel: PendingPanel,
  previous: ReadonlyMap<string, number>,
): Map<string, number> | undefined {
  const counts = new Map<string, number>();
  for (const prompt of panel.prompts) counts.set(prompt, (counts.get(prompt) ?? 0) + 1);
  for (const [prompt, count] of previous) {
    if ((counts.get(prompt) ?? 0) >= count) continue;
    if (
      !panel.complete ||
      panel.prompts.some((title) => title !== prompt && prompt.startsWith(title))
    ) {
      return undefined;
    }
  }
  return counts;
}

export class PendingSubmissions {
  private previous = new Map<string, number>();
  private readonly ambiguous = new WeakSet<Candidate>();
  /** Title-count ambiguity only; exact deferred acceptance is candidate.hasPendingNativeSubmission. */
  isAmbiguous(candidate: Candidate): boolean {
    return this.ambiguous.has(candidate);
  }
  observe(
    frame: QuestionFrame,
    view: QuestionView | undefined,
    state: CodexQuestionCandidates,
    queuedPanelVisible: boolean,
  ): void {
    const panel = nativePendingPanel(frame, queuedPanelVisible);
    if (!panel.complete && panel.prompts.some((prompt) => prefixesAcceptedTitle(prompt, state)))
      return;
    const counts = occurrenceCounts(panel, this.previous);
    if (!counts) return;
    for (const [prompt, count] of counts) {
      const added = count - (this.previous.get(prompt) ?? 0);
      if (added <= 0) continue;
      const queued = state.availableAcceptedQueuedCandidates();
      const live =
        view?.kind === "queued"
          ? queued.filter((candidate) => matchesQuestion(view, candidate.questions[0].definition))
          : [];

      const candidates = queued.filter(
        (candidate) =>
          candidate.questions[0].definition.prompt === prompt &&
          !(live.length === 1 && live[0] === candidate),
      );
      if (candidates.length === added) {
        for (const candidate of candidates) state.markPendingSubmission(candidate);
      } else {
        // Pending rows contain titles, not IDs. Keep uncertain identities until
        // a native acceptance or turn boundary disambiguates them.
        for (const candidate of candidates) this.ambiguous.add(candidate);
      }
    }
    this.previous = counts;
  }
}

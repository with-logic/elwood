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
    const panelIsIncomplete = !panel.complete;
    const visibleTitleMayBePartial = panel.prompts.some(
      (title) => title !== prompt && prompt.startsWith(title),
    );
    if (panelIsIncomplete || visibleTitleMayBePartial) return undefined;
  }
  return counts;
}

export class PendingSubmissions {
  private previous = new Map<string, number>();
  // Accounted occurrences have a match or a known title ambiguity. The rest can wait for
  // metadata while their row is visible in this turn.
  private accounted = new Map<string, number>();
  private epoch = 0;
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
    if (this.epoch !== state.questionEpoch) {
      this.epoch = state.questionEpoch;
      this.accounted = this.previous;
    }
    const panel = nativePendingPanel(frame, queuedPanelVisible);
    if (!panel.complete && panel.prompts.some((prompt) => prefixesAcceptedTitle(prompt, state)))
      return;
    const counts = occurrenceCounts(panel, this.previous);
    if (!counts) return;
    const accounted = new Map(counts);
    for (const [prompt, count] of counts) {
      const prior = this.accounted.get(prompt) ?? 0;
      const added = count - prior;
      if (added <= 0) continue;
      if (!this.reconcile(prompt, added, view, state)) accounted.set(prompt, prior);
    }
    this.previous = counts;
    this.accounted = accounted;
  }

  /** An unknown title can be retried. Known but indistinguishable candidates retain their hold. */
  private reconcile(
    prompt: string,
    added: number,
    view: QuestionView | undefined,
    state: CodexQuestionCandidates,
  ): boolean {
    const queued = state.availableAcceptedQueuedCandidates();
    const matching = queued.filter(
      (candidate) => candidate.questions[0].definition.prompt === prompt,
    );
    if (!matching.length) return false;
    const live =
      view?.kind === "queued"
        ? queued.filter((candidate) => matchesQuestion(view, candidate.questions[0].definition))
        : [];

    const candidates = matching.filter(
      (candidate) => !(live.length === 1 && live[0] === candidate),
    );
    if (candidates.length === added) {
      for (const candidate of candidates) state.markPendingSubmission(candidate);
    } else {
      // Pending rows contain titles, not IDs. Keep uncertain identities until
      // a native acceptance or turn boundary disambiguates them.
      for (const candidate of candidates) this.ambiguous.add(candidate);
    }
    return true;
  }
}

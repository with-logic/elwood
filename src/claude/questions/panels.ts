/** Rendered Claude panels corroborate a hook candidate before native input (PRD §5.10). */
import type { QuestionFrame } from "../../core/questions/adapter.ts";
import type { QuestionNotificationErrors } from "../../core/questions/notification-errors.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type { ElwoodQuestionRequest, QuestionDefinition } from "../../core/questions/types.ts";
import { claudeDialogInputGraceMs } from "../dialog-input-grace.ts";
import {
  type Candidate,
  candidatePanel,
  composerClosesCandidate,
  isLiveEmptyComposer,
} from "./candidate.ts";
import { questionFrameHoldsInput } from "./screen.ts";

function couldOwnPanel(panel: ReturnType<typeof candidatePanel>): boolean {
  return panel.matchesNativePanel || panel.screen?.kind === "review";
}

/** The panel has no call ID. Even an unresolved hook can own the current question or review. */
export function hasCompetingPanelOwner(
  frame: QuestionFrame,
  owner: Candidate,
  candidates: ReadonlyMap<string, Candidate>,
): boolean {
  if (candidates.size < 2) return false;
  const held = questionFrameHoldsInput(frame);
  for (const candidate of candidates.values()) {
    if (candidate !== owner && couldOwnPanel(candidatePanel(frame, candidate, held))) return true;
  }
  return false;
}

export class ClaudeQuestionPanels {
  private ambiguous: WeakSet<Candidate> | undefined;
  private readonly retiredForAmbiguity = new WeakSet<ElwoodQuestionRequest>();
  held = false;
  lastNativeQuestions: readonly QuestionDefinition[] | undefined;
  isAmbiguous(candidate: Candidate): boolean {
    return this.ambiguous?.has(candidate) === true;
  }
  render(
    frame: QuestionFrame,
    candidates: ReadonlyMap<string, Candidate>,
    registry: QuestionRegistry,
    notifications: QuestionNotificationErrors,
    close: (candidate: Candidate) => void,
    publish: (candidate: Candidate) => void,
  ): void {
    this.held = questionFrameHoldsInput(frame);
    const panels = [...candidates.values()].map((candidate) =>
      candidatePanel(frame, candidate, this.held),
    );
    const matching = panels.filter(couldOwnPanel);
    if (matching.length > 1) {
      this.withholdAmbiguous(matching, candidates, registry, notifications);
      return;
    }
    this.ambiguous = undefined;
    const hasLiveEmptyComposer = isLiveEmptyComposer(frame);
    for (const { candidate, screen, matchesNativePanel } of panels) {
      if (candidate.pendingHooks > 0 || candidates.get(candidate.nativeKey) !== candidate) continue;
      if (matchesNativePanel) candidate.seenChrome = true;
      if (screen?.kind === "question") {
        this.lastNativeQuestions = candidate.questions;
        candidate.inputReadyAtMs ??= performance.now() + claudeDialogInputGraceMs;
      }
      if (hasLiveEmptyComposer && composerClosesCandidate(candidate)) {
        close(candidate);
        continue;
      }
      if (candidate.publishable && screen?.kind === "question") {
        // An unwritten request withheld for panel ambiguity may get a fresh ID after disambiguation.
        const prior = registry.find(candidate.nativeKey);
        if (prior && this.retiredForAmbiguity.has(prior))
          registry.closeForElwood(prior.id, "unavailable");
        publish(candidate);
      }
    }
  }
  private withholdAmbiguous(
    matching: readonly ReturnType<typeof candidatePanel>[],
    candidates: ReadonlyMap<string, Candidate>,
    registry: QuestionRegistry,
    notifications: QuestionNotificationErrors,
  ): void {
    // A permission outcome can run during a close observer, before another frame.
    this.ambiguous = new WeakSet(matching.map((panel) => panel.candidate));
    for (const { candidate } of matching) {
      if (this.isAmbiguous(candidate) && candidates.get(candidate.nativeKey) === candidate)
        this.retireAmbiguous(candidate, registry, notifications);
    }
  }

  private retireAmbiguous(
    candidate: Candidate,
    registry: QuestionRegistry,
    notifications: QuestionNotificationErrors,
  ): void {
    const request = registry.find(candidate.nativeKey);
    if (!(request && registry.get(request.id))) return;
    if (candidate.expectedAnswers === undefined) this.retiredForAmbiguity.add(request);
    notifications.capture(() => registry.retireUnconfirmed(request.id));
  }
}

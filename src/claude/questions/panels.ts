/** Rendered Claude panels corroborate a hook candidate before native input (PRD §5.10). */
import type { QuestionFrame } from "../../core/questions/adapter.ts";
import type { QuestionNotificationErrors } from "../../core/questions/notification-errors.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type { QuestionDefinition } from "../../core/questions/types.ts";
import { claudeDialogInputGraceMs } from "../dialog-input-grace.ts";
import {
  type Candidate,
  candidatePanel,
  composerClosesCandidate,
  isLiveEmptyComposer,
} from "./candidate.ts";
import { questionFrameHoldsInput } from "./screen.ts";

export class ClaudeQuestionPanels {
  held = false;
  lastNativeQuestions: readonly QuestionDefinition[] | undefined;
  render(
    frame: QuestionFrame,
    candidates: ReadonlyMap<string, Candidate>,
    registry: QuestionRegistry,
    notifications: QuestionNotificationErrors,
    close: (candidate: Candidate) => void,
    publish: (candidate: Candidate) => void,
  ): void {
    this.held = questionFrameHoldsInput(frame);
    const panels = [...candidates.values()]
      .filter((candidate) => candidate.pendingHooks === 0)
      .map((candidate) => candidatePanel(frame, candidate, this.held));
    const matching = panels.filter((panel) => panel.matchesNativePanel);
    if (matching.length > 1) {
      // The UI has no native ID: ambiguity cannot grant or retain answer authority.
      for (const { candidate } of matching) {
        const request = registry.find(candidate.nativeKey);
        if (request) notifications.capture(() => registry.retireUnconfirmed(request.id));
      }
      return;
    }
    const hasLiveEmptyComposer = isLiveEmptyComposer(frame);
    for (const { candidate, screen, matchesNativePanel } of panels) {
      if (candidates.get(candidate.nativeKey) !== candidate) continue;
      if (matchesNativePanel) candidate.seenChrome = true;
      if (screen?.kind === "question") {
        this.lastNativeQuestions = candidate.questions;
        candidate.inputReadyAtMs ??= performance.now() + claudeDialogInputGraceMs;
      }
      if (hasLiveEmptyComposer && composerClosesCandidate(candidate)) {
        close(candidate);
        continue;
      }
      if (candidate.publishable && screen?.kind === "question") publish(candidate);
    }
  }
}

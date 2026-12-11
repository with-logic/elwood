/** Index possible owners of the completed Claude question frame before dispatch (PRD §5.10). */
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
import { closingFromStop } from "./stop-closure.ts";

/** The UI supplies no tool ID, including on Submit. Pending candidates can own the panel. */
export class ClaudeQuestionPanels {
  private frame: QuestionFrame | undefined;
  private readonly owners = new Set<Candidate>();

  private readonly retiredForAmbiguity = new WeakSet<ElwoodQuestionRequest>();
  held = false;
  lastNativeQuestions: readonly QuestionDefinition[] | undefined;

  render(
    frame: QuestionFrame,
    candidates: ReadonlyMap<string, Candidate>,
    registry: QuestionRegistry,
    notifications: QuestionNotificationErrors,
    close: (candidate: Candidate) => void,
  ): void {
    this.held = questionFrameHoldsInput(frame);
    const panels = this.read(frame, this.held, candidates.values());
    const composer = isLiveEmptyComposer(frame);
    for (const { candidate, screen, matchesNativePanel } of panels) {
      if (this.frame !== frame) return; // A close observer rendered a newer frame.
      if (candidates.get(candidate.nativeKey) !== candidate) continue;
      if (this.ambiguous(candidate)) {
        this.retireAmbiguous(candidate, registry, notifications);
        continue;
      }
      if (candidate.pendingHooks > 0 || closingFromStop.has(candidate)) continue;
      if (matchesNativePanel) candidate.seenChrome = true;
      if (screen?.kind === "question") {
        this.lastNativeQuestions = candidate.questions;
        candidate.inputReadyAtMs ??= performance.now() + claudeDialogInputGraceMs;
        if (candidate.publishable) this.publish(candidate, registry, notifications);
      } else if (composer && composerClosesCandidate(candidate)) {
        close(candidate);
      }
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

  private publish(
    candidate: Candidate,
    registry: QuestionRegistry,
    notifications: QuestionNotificationErrors,
  ): void {
    const prior = registry.find(candidate.nativeKey);
    if (prior) {
      if (!this.retiredForAmbiguity.has(prior)) return;
      // This entry already emitted its close. Release it before issuing a fresh public ID.
      registry.closeForElwood(prior.id, "unavailable");
    }
    notifications.capture(() =>
      registry.publish(candidate.nativeKey, "blocking", candidate.questions),
    );
  }
  private read(frame: QuestionFrame, held: boolean, candidates: Iterable<Candidate>) {
    this.frame = undefined;
    this.owners.clear();
    const panels = Array.from(candidates, (candidate) => this.inspect(frame, candidate, held));
    this.frame = frame;
    return panels;
  }
  private inspect(frame: QuestionFrame, candidate: Candidate, held: boolean) {
    const panel = candidatePanel(frame, candidate, held);
    if (panel.matchesNativePanel || panel.screen?.kind === "review") this.owners.add(candidate);
    return panel;
  }
  /** A hook can replace the owner between a paint and a key, without another render. */
  add(candidate: Candidate): void {
    const paint = this.frame;
    if (this.held && paint) {
      this.frame = undefined;
      this.inspect(paint, candidate, true);
      this.frame = paint;
    }
  }
  remove(candidate: Candidate): void {
    this.owners.delete(candidate);
  }
  clear(): void {
    this.held = false;
    this.frame = undefined;
    this.owners.clear();
  }
  private ambiguous(candidate: Candidate): boolean {
    return this.owners.size > 1 && this.owners.has(candidate);
  }
  /** The driver's own layout predicate has matched. With rivals, also require the indexed paint. */
  owns(frame: QuestionFrame, candidate: Candidate, candidateCount: number): boolean {
    if (candidateCount === 1) return true;
    const paint = this.frame;
    return (
      this.owners.size === 1 &&
      this.owners.has(candidate) &&
      paint?.lines === frame.lines &&
      paint.cursorRow === frame.cursorRow &&
      paint.cursorX === frame.cursorX &&
      paint.cursorLineBefore === frame.cursorLineBefore &&
      paint.cursorCellDimmed === frame.cursorCellDimmed
    );
  }
}

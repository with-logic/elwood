/** Index possible owners of the completed Claude question frame before dispatch (PRD §5.10). */
import type { QuestionFrame } from "../../core/questions/adapter.ts";
import { readQuestionFrame } from "../../core/questions/input.ts";
import type { QuestionNotificationErrors } from "../../core/questions/notification-errors.ts";
import type { QuestionRegistry } from "../../core/questions/registry.ts";
import type { ElwoodQuestionRequest, QuestionDefinition } from "../../core/questions/types.ts";
import { captureNativePaintGeneration } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { claudeDialogInputGraceMs } from "../dialog-input-grace.ts";
import { panelRivalsAtAdmission } from "./admission.ts";
import {
  type Candidate,
  candidatePanel,
  composerClosesCandidate,
  isLiveEmptyComposer,
} from "./candidate.ts";
import type { QuestionHookBinding } from "./hook-binding.ts";
import { questionFrameHoldsInput } from "./screen.ts";
import { closingFromStop } from "./stop-closure.ts";

/** The UI supplies no tool ID, including on Submit. Pending candidates can own the panel. */
export class ClaudeQuestionPanels {
  private frame: QuestionFrame | undefined;
  private readonly owners = new Set<Candidate>();

  private readonly paintSinceOwnershipChange = new WeakMap<Candidate, () => number | undefined>();
  private readonly terminal: ElwoodTerminal | undefined;
  constructor(terminal?: ElwoodTerminal) {
    this.terminal = terminal;
  }
  private readonly retiredForAmbiguity = new WeakSet<ElwoodQuestionRequest>();
  private readonly disambiguatedOnOldPaint = new WeakSet<Candidate>();
  held = false;
  lastNativeQuestions: readonly QuestionDefinition[] | undefined;

  /** Reconcile the completed frame, publishing or closing requests. Their observers can render again. */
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
        const request = registry.find(candidate.nativeKey);
        this.retireAmbiguous(candidate, request, registry, notifications);
        continue;
      }
      if (
        candidate.pendingHooks ||
        closingFromStop.has(candidate) ||
        !this.hasFreshPaint(candidate)
      )
        continue;
      if (matchesNativePanel) candidate.seenChrome = true;
      if (screen?.kind === "question") {
        this.noteCompletePicker(candidate);
        if (candidate.publishable) this.publish(candidate, registry, notifications);
      } else if (composer && composerClosesCandidate(candidate)) {
        close(candidate);
      }
    }
  }
  /** Withdraw published rivals after hook binding, using owners already matched to this paint. */
  retirePublishedRivals(
    binding: QuestionHookBinding,
    registry: QuestionRegistry,
    notifications: QuestionNotificationErrors,
  ): void {
    // Close observers can replace a native call, so capture the original public identities first.
    const rivals = panelRivalsAtAdmission(binding, this.owners).map((candidate) => ({
      candidate,
      request: registry.find(candidate.nativeKey),
    }));
    for (const { candidate, request } of rivals)
      this.retireAmbiguous(candidate, request, registry, notifications);
  }

  private retireAmbiguous(
    candidate: Candidate,
    request: ElwoodQuestionRequest | undefined,
    registry: QuestionRegistry,
    notifications: QuestionNotificationErrors,
  ): void {
    if (!(request && registry.get(request.id))) return;
    if (candidate.expectedAnswers === undefined) this.retiredForAmbiguity.add(request);
    notifications.capture(() => registry.retireUnconfirmed(request.id));
  }

  /** Reconcile any repaint received while the caller decided, or publish from permission alone. */
  settleDecision(
    candidate: Candidate,
    registry: QuestionRegistry,
    notifications: QuestionNotificationErrors,
    mayPublishEarly: boolean,
  ): void {
    const prior = registry.find(candidate.nativeKey);
    if (!prior) {
      this.requireNextPaint(candidate);
      if (mayPublishEarly && this.canPublishFromPermission(candidate))
        this.publish(candidate, registry, notifications);
      return;
    }
    if (!this.retiredForAmbiguity.has(prior)) {
      if (candidate.inputReadyAtMs === undefined) this.requireNextPaint(candidate);
      return;
    }
    if (candidate.pendingHooks || closingFromStop.has(candidate)) return;
    const frame = this.terminal ? readQuestionFrame(this.terminal) : this.frame;
    if (
      frame &&
      this.owns(frame, candidate) &&
      candidatePanel(frame, candidate, this.held).screen?.kind === "question"
    ) {
      this.noteCompletePicker(candidate);
      this.publish(candidate, registry, notifications);
    }
  }

  private noteCompletePicker(candidate: Candidate): void {
    candidate.seenChrome = true;
    this.lastNativeQuestions = candidate.questions;
    candidate.inputReadyAtMs ??= performance.now() + claudeDialogInputGraceMs;
  }
  private canPublishFromPermission(candidate: Candidate): boolean {
    const permissionSettled = candidate.confirmedByPermission && candidate.pendingHooks === 0;
    const stillOpen = !closingFromStop.has(candidate);
    const needsFreshPaint = this.disambiguatedOnOldPaint.has(candidate);
    return permissionSettled && stillOpen && !needsFreshPaint && !this.ambiguous(candidate);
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
    this.requireNextPaint(candidate);
    const paint = this.frame;
    if (this.held && paint) {
      this.frame = undefined;
      this.inspect(paint, candidate, true);
      this.frame = paint;
    }
  }
  remove(candidate: Candidate): void {
    // The last visible picker may belong to the removed rival. The survivor needs a new paint.
    if (this.owners.delete(candidate) && this.owners.size === 1) {
      for (const remaining of this.owners) {
        this.requireNextPaint(remaining);
        this.disambiguatedOnOldPaint.add(remaining);
      }
    }
  }
  /** Capture PTY receipt at the ownership change, including output still queued for rendering. */
  requireNextPaint(candidate: Candidate): void {
    if (this.terminal)
      this.paintSinceOwnershipChange.set(candidate, captureNativePaintGeneration(this.terminal));
  }
  private hasFreshPaint(candidate: Candidate): boolean {
    const paint = this.paintSinceOwnershipChange.get(candidate);
    return !paint || paint() !== undefined;
  }
  clear(): void {
    this.held = false;
    this.frame = undefined;
    this.owners.clear();
  }
  private ambiguous(candidate: Candidate): boolean {
    return this.owners.size > 1 && this.owners.has(candidate);
  }
  /** Every key needs the unique owner of the same completed paint the driver just matched. */
  owns(frame: QuestionFrame, candidate: Candidate): boolean {
    const uniqueOwner = this.owners.size === 1 && this.owners.has(candidate);
    const paint = this.frame;
    const samePaint =
      paint?.lines === frame.lines &&
      paint.cursorRow === frame.cursorRow &&
      paint.cursorX === frame.cursorX &&
      paint.cursorLineBefore === frame.cursorLineBefore &&
      paint.cursorCellDimmed === frame.cursorCellDimmed;
    return uniqueOwner && samePaint && this.hasFreshPaint(candidate);
  }
}

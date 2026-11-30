/**
 * Who answers each appearance of Codex's update offer: Elwood's one bounded skip, raw
 * caller input, or a host's structured answer (PRD §5.5, §5.13; C-CODEX-12, C-CODEX-17,
 * C-CODEX-27, C-ATTN-13).
 */
import { trustGateVisible } from "../../core/trust/blocking.ts";
import type { TrustClearance } from "../../core/trust/clearance.ts";
import {
  type CodexUpdateAnswerProof,
  type DrawnUpdateOffer,
  guardedHostUpdateAnswer,
} from "./answer-evidence.ts";
import { safeUpdateOption, skipRows } from "./selection.ts";
import { startCodexUpdateSkip } from "./skip-attempt.ts";
import { CodexUpdatePromptTracker } from "./tracker.ts";
import type {
  CodexUpdateAnswerAttempt,
  CodexUpdateAnswerFailure,
  CodexUpdateObservation,
  UpdateSkipAttempt,
  UpdateSkipOutcome,
  UpdateSkipRequest,
} from "./types.ts";

type CodexUpdateSkipsOptions = {
  readonly clearance: TrustClearance;
  /**
   * The live session's input hold. Supplying it also defers clearance: the tracker waits
   * for `observeClearance`, which the session calls once a frame's retained input is
   * classified. Without it, as for a static caller, the tracker checks clearance itself
   * on each frame without the offer.
   */
  readonly inputHeld: (() => boolean) | undefined;
  /** The responder's lifetime: closing ends every skip and answer. */
  readonly signal: AbortSignal;
  readonly onStateChange: (() => void) | undefined;
};

/** Starts one bounded skip per offer unless the host owns the offer. */
export class CodexUpdateSkips {
  private readonly tracker: CodexUpdatePromptTracker;
  private readonly clearance: TrustClearance;
  private readonly inputHeld: () => boolean;
  private readonly signal: AbortSignal;
  private readonly onStateChange: (() => void) | undefined;
  // The update-screen generation that owns the skip latch (0 = none). Only that
  // generation's own completion may release it; a stale completion is a no-op.
  private skipGeneration = 0;
  private attempt: UpdateSkipAttempt | undefined;
  // Raw caller input owns an unresolved update until a native composer clears it.
  private callerOwned = false;
  private latest: DrawnUpdateOffer | undefined;
  private offerPaint = { hostKeyClaimed: false };
  private revokeAnswer: ((category: CodexUpdateAnswerFailure) => void) | undefined;

  constructor({ clearance, inputHeld, signal, onStateChange }: CodexUpdateSkipsOptions) {
    this.clearance = clearance;
    this.inputHeld = inputHeld ?? (() => false);
    this.signal = signal;
    this.onStateChange = onStateChange;
    this.tracker = new CodexUpdatePromptTracker(clearance, inputHeld !== undefined);
  }

  /** A reread can end an existing repaint without counting as new Codex output. */
  observeReread(frame: string): void {
    this.attempt?.observeFrame(frame, false);
  }

  observeClearance(frame: string): void {
    if (this.tracker.needsClearance)
      this.tracker.observeClearance(!this.inputHeld() && this.clearance(frame));
    this.attempt?.observeClearance(frame);
  }

  /** Raw caller input owns the offer on screen and ends any skip or answer of it. */
  callerInput(): void {
    this.revokeAnswer?.("aborted");
    this.attempt?.cancel();
    this.callerOwned ||= this.tracker.unresolved;
  }

  /** Codex is repainting after a skip's key, so input stays held (C-CODEX-27). */
  ownsRepaint(): boolean {
    return this.attempt?.ownsRepaint() === true;
  }

  /** Observes native draws before queued input can repaint them. */
  observe(
    screenText: string,
    writeAutomation: UpdateSkipRequest["writeAutomation"],
    readFrame: UpdateSkipRequest["readFrame"],
    printed = true,
  ): CodexUpdateObservation {
    this.callerOwned &&= this.tracker.unresolved; // a later appearance is new
    const renewAttention = this.tracker.renewsAttention(screenText);
    const onUpdateScreen = this.tracker.observe(screenText);
    this.attempt?.observeFrame(screenText, true);
    if (onUpdateScreen && printed) this.offerPaint = { hostKeyClaimed: false };
    const offer = onUpdateScreen
      ? { screenText, writeAutomation, readFrame, paint: this.offerPaint }
      : undefined;
    this.latest = offer;
    const generation = this.tracker.currentGeneration;
    const outcome = offer && !this.callerOwned ? this.startSkip(generation, offer) : undefined;
    return { generation, renewAttention, outcome };
  }

  /** The host keeps ownership on every outcome, so automatic skipping cannot resume. */
  answer(proof: CodexUpdateAnswerProof): CodexUpdateAnswerAttempt | undefined {
    const latest = this.latest;
    if (!(latest && proof.confirms(latest.screenText) && proof.matchesOffer(latest.screenText)))
      return undefined;
    let revoked: CodexUpdateAnswerFailure | undefined;
    const { number, label } = proof.choice;
    const select: UpdateSkipRequest["select"] = (_frame, rows) =>
      skipRows(rows).find((row) => row.number === number && row.label === label);
    const writeAutomation = guardedHostUpdateAnswer(() => this.latest, proof);
    const generation = this.tracker.currentGeneration;
    this.skipGeneration = generation;
    const attempt = this.start(
      { ...latest, writeAutomation },
      number,
      select,
      () => undefined,
      proof,
    );
    const revoke = (category: CodexUpdateAnswerFailure) => {
      revoked ??= category;
      attempt.cancel();
    };
    this.revokeAnswer = revoke;
    const declined = (): CodexUpdateAnswerFailure => {
      if (revoked) return revoked;
      if (this.signal.aborted) return "aborted";
      if (this.tracker.hasSupersedingGeneration(generation)) return "frame";
      return attempt.keyWritten() ? "native_acceptance" : "frame";
    };
    const result = attempt.settled
      .then(
        (completion) => (completion === "answered" ? ("answered" as const) : declined()),
        () => revoked ?? ("terminal_write" as const),
      )
      // The public answer stays busy until this callback clears the old cancel handler.
      .finally(() => {
        this.revokeAnswer = undefined;
      });
    return { result, cancel: revoke, keyWritten: attempt.keyWritten };
  }

  /** Elwood's skip of an appearance it has not answered yet, as a startup outcome. */
  private startSkip(generation: number, offer: DrawnUpdateOffer): UpdateSkipOutcome | undefined {
    const { screenText } = offer;
    // A trust gate (held allowlisted candidate or off-allowlist) is never ELIGIBLE for
    // update-skip automation, even when its rows resemble the update options. This gates
    // the WRITE only: the tracker still counts such a frame as an update appearance, so
    // generation latching and re-arming are unaffected.
    if (this.skipGeneration === generation || trustGateVisible(screenText, "codex")) return;
    const parsed = this.tracker.classify(screenText);
    const option = safeUpdateOption(screenText, parsed.options ?? [])?.number ?? null;
    if (!(option && this.tracker.currentFramePredicate()(screenText))) return;
    // Latch this appearance before writing; rejection can release the latch for a later
    // frame, while success requires observed clearance (C-CODEX-17).
    this.skipGeneration = generation;
    const attempt = this.start(offer, option, safeUpdateOption, () => {
      this.skipGeneration = 0;
    });
    return {
      outcome: { kind: "attempted", prompt: "update", input: option },
      settled: attempt.settled,
    };
  }

  private start(
    offer: DrawnUpdateOffer,
    option: string,
    select: UpdateSkipRequest["select"],
    releaseLatch: () => void,
    answerProof?: CodexUpdateAnswerProof,
  ): UpdateSkipAttempt {
    this.attempt = startCodexUpdateSkip({
      option,
      generation: this.tracker.currentGeneration,
      screenText: offer.screenText,
      tracker: this.tracker,
      writeAutomation: offer.writeAutomation,
      readFrame: offer.readFrame,
      signal: this.signal,
      clearance: this.clearance,
      inputHeld: this.inputHeld,
      confirms: answerProof?.confirms,
      retrySameText: answerProof && (() => !this.offerPaint.hostKeyClaimed),
      select,
      releaseLatch,
      repaintExpired: () => this.onStateChange?.(),
    });
    return this.attempt;
  }
}

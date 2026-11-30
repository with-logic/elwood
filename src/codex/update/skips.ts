/**
 * Who answers each appearance of Codex's update offer: Elwood's one bounded skip, raw
 * caller input, or a host's structured answer (PRD §5.5, §5.13; C-CODEX-12, C-CODEX-17,
 * C-CODEX-27, C-ATTN-13).
 */
import type { AnswerFailureCategory } from "../../core/dialogs/trust-answer/io.ts";
import { trustGateVisible } from "../../core/trust/blocking.ts";
import type { TrustClearance } from "../../core/trust/clearance.ts";
import { safeUpdateOption, skipRows } from "./selection.ts";
import { startCodexUpdateSkip } from "./skip-attempt.ts";
import { CodexUpdatePromptTracker } from "./tracker.ts";
import type {
  CodexUpdateAnswerAttempt,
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

/** The offer on screen, with the writer and reader the session made for its frame. */
type OfferOnScreen = {
  readonly screenText: string;
  readonly writeAutomation: UpdateSkipRequest["writeAutomation"];
  readonly readFrame: UpdateSkipRequest["readFrame"];
};

/**
 * Tracks the session's update offer appearances and starts at most one bounded skip of
 * each, unless raw caller input or a host's answer owns it.
 */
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
  private latest: OfferOnScreen | undefined;
  private revokeAnswer: ((category: AnswerFailureCategory) => void) | undefined;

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

  /**
   * Each frame, after trust. One bounded skip belongs to one appearance. Unknown
   * replacements disable reauthorization immediately; a fresh banner with a valid current
   * safe-option block or authoritative native clearance can rearm it. The live observer
   * confirms clearance after this frame's retained hold is classified, before queued input
   * can repaint it.
   */
  observe(
    screenText: string,
    writeAutomation: UpdateSkipRequest["writeAutomation"],
    readFrame: UpdateSkipRequest["readFrame"],
  ): CodexUpdateObservation {
    this.callerOwned &&= this.tracker.unresolved; // a later appearance is new
    const renewAttention = this.tracker.renewsAttention(screenText);
    const onUpdateScreen = this.tracker.observe(screenText);
    this.attempt?.observeFrame(screenText, true);
    const offer = { screenText, writeAutomation, readFrame };
    this.latest = onUpdateScreen ? offer : undefined;
    const generation = this.tracker.currentGeneration;
    const automatable = onUpdateScreen && !this.callerOwned;
    const outcome = automatable ? this.startSkip(generation, offer) : undefined;
    return { generation, renewAttention, outcome };
  }

  /**
   * A host's answer with the skip row `label` of the offer on screen. The appearance stays
   * the host's: Elwood's skip does not restart on it, whatever the answer's outcome.
   */
  answer(label: string): CodexUpdateAnswerAttempt | undefined {
    const latest = this.latest;
    // The tracker parses each frame's rows as `updateDialogOptions` does.
    const select: UpdateSkipRequest["select"] = (_frame, rows) =>
      skipRows(rows ?? []).find((row) => row.label === label);
    const row =
      latest && select(latest.screenText, this.tracker.classify(latest.screenText).options);
    if (!(latest && row) || this.signal.aborted) return undefined;
    let revoked: AnswerFailureCategory | undefined;
    // The host owns this appearance: Elwood's skip stays out of it, even after a failed
    // skip of its own released the latch, and the answer never releases it.
    this.skipGeneration = this.tracker.currentGeneration;
    const attempt = this.start(latest, row.number, select, () => undefined);
    const revoke = (category: AnswerFailureCategory) => {
      revoked ??= category;
      attempt.cancel();
    };
    this.revokeAnswer = revoke;
    const declined = (): AnswerFailureCategory => {
      if (revoked) return revoked;
      if (this.signal.aborted) return "aborted";
      return attempt.keyWritten() ? "native_acceptance" : "frame";
    };
    const result = attempt.settled
      .then(
        (completion) => (completion === "answered" ? ("answered" as const) : declined()),
        () => revoked ?? ("terminal_write" as const),
      )
      // `CodexUpdateAnswers` stays busy until this settles, so no second answer can install
      // its own `revokeAnswer` before this one is cleared.
      .finally(() => {
        this.revokeAnswer = undefined;
      });
    return { result, cancel: revoke, keyWritten: attempt.keyWritten };
  }

  /** Elwood's skip of an appearance it has not answered yet, as a startup outcome. */
  private startSkip(generation: number, offer: OfferOnScreen): UpdateSkipOutcome | undefined {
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
    offer: OfferOnScreen,
    option: string,
    select: UpdateSkipRequest["select"],
    releaseLatch: () => void,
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
      select,
      releaseLatch,
      repaintExpired: () => this.onStateChange?.(),
    });
    return this.attempt;
  }
}

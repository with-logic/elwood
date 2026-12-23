/**
 * Claude records how a turn ended once the turn has output. A finished screen waits for that
 * record or for `Stop`, then stands in. A turn with no output ends from the screen (C-TURN-02).
 */
import { runContained, runEach } from "../../core/contained.ts";
import { confirmNativeBoundary } from "../../core/simple/native-boundary.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import { deadlineClock } from "../../core/timers.ts";
import {
  turnEndRecordLimitSeconds,
  turnEndUnrecordedWarning,
} from "../../core/warnings/turn-end-hold.ts";
import { type StatusEvidenceKind, statusTarget } from "../../runtime/status-evidence.ts";
import { renderIsSettled } from "../../terminal/cursor.ts";
import { claudeTurnRecord } from "../transcript/interrupt.ts";
import type { ClaudeSessionImpl } from "./instance.ts";

/** Claude writes an interrupt about 165 ms after Escape. The usual poll is 500 ms. */
const recheckMs = 100;

type RenderedEndSession = Pick<
  ClaudeSessionImpl,
  | "closing"
  | "elwoodSessionId"
  | "emitWarnings"
  | "status"
  | "submissionLedger"
  | "submitEvidence"
  | "terminal"
>;

/** One turn's finished screen, kept until the turn's end is reported. */
type FinishedScreen = {
  /** Any later Enter replaces this, and a failed one restores it. */
  readonly enter: symbol;
  readonly seenAt: number;
  readonly timer: ReturnType<typeof setInterval>;
  /** A dialog came up since, so what happens to the dialog decides the status. */
  behindDialog: boolean;
};

export class ClaudeRenderedEnd {
  private readonly session: RenderedEndSession;
  private readonly scanTranscript: () => void;
  /** The transcript holds output that nothing has ended yet. */
  private owesEnd = false;
  private screen: FinishedScreen | undefined;

  constructor(session: RenderedEndSession, scanTranscript: () => void) {
    this.session = session;
    this.scanTranscript = scanTranscript;
    session.closing.signal.addEventListener("abort", () => this.drop(), { once: true });
  }

  readRecord(item: unknown): void {
    const found = claudeTurnRecord(item);
    if (found) this.owesEnd = found === "output";
  }

  /** An accepted Stop ends the output before it, even when guidance holds the session running. */
  noteStop(): void {
    this.owesEnd = false;
  }

  /** The screen looks finished, but the turn's end is not reported yet. */
  get isWaiting(): boolean {
    return this.current() !== undefined;
  }

  /** Why a finished screen may not end this turn yet. New work takes back an earlier one. */
  observe(kind: StatusEvidenceKind, workingVisible = false, cause?: string): string | undefined {
    const { session } = this;
    const startsWork = statusTarget(kind, { workingVisible }) === "running";
    // Some work, such as `/compact`, starts with no record of its own.
    if (startsWork && session.status === "ready") this.owesEnd = false;
    // A caller's message can still be canceled before its Enter.
    if (startsWork && kind !== "caller_submitted") this.drop();
    if (kind === "blocking_prompt_shown" && this.screen) this.screen.behindDialog = true;
    // Evidence with a cause has already waited for something else.
    if (kind !== "rendered_turn_ended" || cause !== undefined || session.status !== "running")
      return undefined;
    runContained(this.scanTranscript);
    // The scan's listeners can close the session.
    if (!this.owesEnd || session.closing.signal.aborted) return undefined;
    if (this.current()?.behindDialog !== false) this.wait();
    return "waiting for Claude to record the turn's end";
  }

  private wait(): void {
    this.drop();
    const timer = outsideStopInput(() =>
      setInterval(() => runContained(() => this.recheck()), recheckMs).unref(),
    );
    const enter = this.session.submissionLedger.physicalEnterToken;
    this.screen = { enter, seenAt: deadlineClock.now(), timer, behindDialog: false };
  }

  private drop(): void {
    clearInterval(this.screen?.timer);
    this.screen = undefined;
  }

  /** The finished screen, unless another Enter came after it. */
  private current(): FinishedScreen | undefined {
    if (this.screen?.enter !== this.session.submissionLedger.physicalEnterToken) this.drop();
    return this.screen;
  }

  /**
   * Ends the turn once Claude has recorded its end, or at the limit. An interrupted `send()`
   * settles only from a finished screen seen while `ready` and drawn in full (C-API-48), so the
   * screen is reported again once both hold.
   */
  private recheck(): void {
    const { session } = this;
    if (this.owesEnd && session.status === "running") runContained(this.scanTranscript);
    const screen = this.current();
    if (!screen) return;
    const endsTurn = session.status === "running" && !screen.behindDialog;
    const isExpired = deadlineClock.now() - screen.seenAt >= turnEndRecordLimitSeconds * 1_000;
    if (endsTurn && this.owesEnd && !isExpired) return;
    const isUnrecorded = endsTurn && this.owesEnd;
    if (endsTurn) this.owesEnd = false;
    const cause = isUnrecorded ? "Claude recorded no end in time" : "Claude recorded its end";
    // A throwing listener must not skip a later step.
    runEach(
      () => {
        if (endsTurn) session.submitEvidence("rendered_turn_ended", false, cause);
      },
      () => {
        if (isUnrecorded && session.status !== "running")
          session.emitWarnings([turnEndUnrecordedWarning("claude", session.elwoodSessionId)]);
      },
      () => {
        // An end that guidance still holds is spent, as it is without a wait (C-HOOK-24).
        const isReported =
          session.status === "ready" ? renderIsSettled(session.terminal) : endsTurn;
        if (!isReported) return;
        this.drop();
        confirmNativeBoundary(session, { kind: "rendered" });
      },
    );
  }
}

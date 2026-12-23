/**
 * Claude records how a turn ended once the turn has output. A finished screen waits for that
 * record or for `Stop`, and ends the turn itself only if neither comes in time. A turn with no
 * output ends from the screen at once (C-TURN-02).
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
import { classifyClaudeTurnRecord } from "../transcript/interrupt.ts";
import type { ClaudeSessionImpl } from "./instance.ts";

/** Claude writes an interrupt about 165 ms after Escape. The usual poll is 500 ms. */
const recheckMs = 100;

type RenderedEndSession = Pick<
  ClaudeSessionImpl,
  | "closing"
  | "elwoodSessionId"
  | "emitWarnings"
  | "isEarlierPrompt"
  | "status"
  | "submissionLedger"
  | "submitEvidence"
  | "terminal"
>;

/** One turn's finished screen, kept until the turn's end is reported. */
type FinishedScreen = {
  /** Any later Enter replaces this, and a failed one restores it. */
  readonly enter: symbol;
  readonly waitStartedAtMs: number;
  readonly timer: ReturnType<typeof setInterval>;
};

export class ClaudeRenderedEnd {
  private readonly session: RenderedEndSession;
  private readonly scanTranscript: () => void;
  /** The transcript holds output from this turn that nothing has ended yet. */
  private owesEnd = false;
  private screen: FinishedScreen | undefined;

  constructor(session: RenderedEndSession, scanTranscript: () => void) {
    this.session = session;
    this.scanTranscript = scanTranscript;
    session.closing.signal.addEventListener("abort", () => this.drop(), { once: true });
  }

  /** Claude can write an earlier prompt's last reply after it accepts the next prompt. */
  readRecord(item: unknown, promptId: string | undefined): void {
    if (this.session.isEarlierPrompt(promptId)) return;
    const found = classifyClaudeTurnRecord(item);
    if (found) this.owesEnd = found === "output";
  }

  /** An accepted Stop ends the output before it, even when guidance holds the session running. */
  noteStop(): void {
    this.owesEnd = false;
  }

  /** Claude accepted another prompt. The output and the finished screen before it are not its own. */
  noteNewTurn(): void {
    this.owesEnd = false;
    this.drop();
  }

  /** A finished screen is kept: its turn's end is not confirmed yet, or not yet reported. */
  get isWaiting(): boolean {
    return this.current() !== undefined;
  }

  /** Why a finished screen may not end this turn yet. New work takes back an earlier one. */
  observe(kind: StatusEvidenceKind, workingVisible = false, cause?: string): string | undefined {
    const { session } = this;
    // Some work, such as `/compact`, starts with no record of its own.
    if (session.status === "ready" && statusTarget(kind, { workingVisible }) === "running")
      this.owesEnd = false;
    if (kind === "rendered_turn_started") this.drop();
    // This turn may go on, but Claude may not have drawn that yet, and may never.
    if (kind === "blocking_prompt_cleared" && this.isWaiting) this.wait();
    // Evidence with a cause has already waited for something else.
    if (kind !== "rendered_turn_ended" || cause !== undefined || session.status !== "running")
      return undefined;
    this.scanTranscript();
    // The scan's listeners can close the session.
    if (!this.owesEnd || session.closing.signal.aborted) return undefined;
    if (!this.isWaiting) this.wait();
    return "waiting for Claude to record the turn's end";
  }

  private wait(): void {
    this.drop();
    const timer = outsideStopInput(() =>
      setInterval(() => runContained(() => this.recheck()), recheckMs).unref(),
    );
    const enter = this.session.submissionLedger.physicalEnterToken;
    this.screen = { enter, waitStartedAtMs: deadlineClock.now(), timer };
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
    if (this.owesEnd && session.status === "running") this.scanTranscript();
    const screen = this.current();
    if (!screen) return;
    const wasRunning = session.status === "running";
    const waitedMs = deadlineClock.now() - screen.waitStartedAtMs;
    const isUnrecorded = wasRunning && this.owesEnd;
    if (isUnrecorded && waitedMs < turnEndRecordLimitSeconds * 1_000) return;
    const cause = isUnrecorded ? "Claude recorded no end in time" : "Claude confirmed its end";
    // A throwing listener must not skip a later step.
    runEach(
      () => {
        if (wasRunning) session.submitEvidence("rendered_turn_ended", false, cause);
      },
      () => {
        if (isUnrecorded && session.status !== "running")
          session.emitWarnings([turnEndUnrecordedWarning("claude", session.elwoodSessionId)]);
      },
      () => {
        // An end that guidance still holds is spent, as it is without a wait (C-HOOK-24).
        const isReady = session.status === "ready";
        // After a failed render no frame can be drawn in full again.
        if (isReady && session.terminal.renderFailed) this.drop();
        if (!(isReady ? renderIsSettled(session.terminal) : wasRunning)) return;
        this.drop();
        confirmNativeBoundary(session, { kind: "rendered" });
      },
    );
  }
}

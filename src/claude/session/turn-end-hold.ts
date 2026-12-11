/**
 * Claude mounts its auto-mode setup offer when a query ends in auto mode, and the offer takes
 * keys from then on. Elwood only sees it once it paints, which can follow the session's own
 * `ready`. So after a turn ends in auto mode, queued Claude input waits for a fresh frame that
 * has stayed unchanged for a settle window and shows Claude's composer with no working
 * indicator and no dialog, for a bounded time. Input the limit releases from a busy or
 * unrecognized screen is reported with a warning. Implements PRD §5.3 and C-ATTN-10.
 */
import { readScreenFacts } from "../../core/screen-facts.ts";
import { deadlineClock } from "../../core/timers.ts";
import { turnEndHoldExpiredWarning } from "../../core/warnings/turn-end-hold.ts";
import type { StatusDecision, StatusEvidenceKind } from "../../runtime/status-evidence.ts";
import { cachedLiveSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { claudeFooterMode } from "../composer/footer.ts";
import { claudeScreenFactTable } from "../screen-table.ts";
import { ClaudeQuestionsSession } from "./questions.ts";

/** How long the end frame must stay unchanged: past the offer's mount-to-paint window. */
export const turnEndSettleMs = 500;
/** Longest queued input waits for that frame after the turn ends (C-ATTN-10). */
export const turnEndPaintLimitMs = 5_000;

/**
 * From a turn's end until a stable, idle, dialog-free composer frame, or the limit. Time is
 * monotonic, so that a wall-clock change cannot shorten or stretch either window.
 */
export class ClaudeTurnEndHold {
  private armedAt: number | undefined;
  private frame: string | undefined;
  private changedAt = 0;
  /** What the last frame read while holding showed: a dialog, or any other unsettled screen. */
  private waitingOn: "dialog" | "screen" | undefined;
  private readonly terminal: () => ElwoodTerminal;
  private readonly expired: () => void;
  private readonly now: () => number;
  constructor(
    terminal: () => ElwoodTerminal,
    expired: () => void,
    now: () => number = deadlineClock.now,
  ) {
    this.terminal = terminal;
    this.expired = expired;
    this.now = now;
  }
  arm(): void {
    this.armedAt = this.now();
    this.frame = undefined;
    this.waitingOn = undefined;
  }
  get armed(): boolean {
    return this.armedAt !== undefined;
  }
  /** Ends the hold; `false`, so that `holds()` can return it. */
  release(): false {
    this.armedAt = undefined;
    return false;
  }
  holds(): boolean {
    if (this.armedAt === undefined) return false;
    const now = this.now();
    if (now - this.armedAt >= turnEndPaintLimitMs) {
      // A dialog holds what waits behind it on its own (C-ATTN-09), so only a busy or
      // unrecognized screen makes the limit worth reporting.
      if (this.waitingOn === "screen") this.expired();
      return this.release();
    }
    const terminal = this.terminal();
    const frame = { text: cachedLiveSnapshot(terminal).text, title: terminal.title };
    const key = `${frame.title}\n${frame.text}`;
    // Only frames read after the hold started count, and any change restarts the window.
    if (key !== this.frame) {
      this.frame = key;
      this.changedAt = now;
    }
    const { facts } = readScreenFacts(claudeScreenFactTable, frame);
    const idle = facts.composer_visible && !facts.working_visible && !facts.blocking_prompt_visible;
    if (idle && now - this.changedAt >= turnEndSettleMs) return this.release();
    this.waitingOn = facts.blocking_prompt_visible ? "dialog" : "screen";
    return true;
  }
}

/** Each native hook, transcript interrupt or rendered ending arms the same hold. */
const turnEndEvidence: ReadonlySet<StatusEvidenceKind> = new Set([
  "hook_turn_ended",
  "transcript_turn_ended",
  "rendered_turn_ended",
]);

/** Every queued Claude writer, paste and Enter alike, also waits for a stable end frame. */
export abstract class ClaudeTurnEndSession extends ClaudeQuestionsSession {
  private turnEndHold: ClaudeTurnEndHold | undefined;
  private get turnEnd(): ClaudeTurnEndHold {
    this.turnEndHold ??= new ClaudeTurnEndHold(
      () => this.terminal,
      () => this.reportExpiredHold(),
    );
    return this.turnEndHold;
  }
  protected clearBlockedStatusAtTurnEnd(
    evidence: "hook_turn_ended" | "transcript_turn_ended",
  ): void {
    // Status clearance reopens the queue before Claude can paint a post-turn auto-mode offer.
    if (this.isAutoModeAtTurnEnd()) this.turnEnd.arm();
    this.submitEvidence("blocking_prompt_cleared", false, evidence);
  }
  override submitEvidence(
    kind: StatusEvidenceKind,
    workingVisible?: boolean,
    cause?: string,
  ): StatusDecision {
    // Resumed work ends the last turn's hold, so input for the running turn is not held.
    if (
      kind === "rendered_turn_started" ||
      kind === "hook_turn_started" ||
      kind === "transcript_turn_started" ||
      (kind === "blocking_prompt_cleared" && workingVisible)
    )
      this.turnEnd.release();
    // Reaching `ready` reopens the queue even when a status observer throws, so the hold is
    // armed first. A turn end seen twice, by its `Stop` and by its rendered end, keeps the
    // first hold. One while `blocked`, by a dismissed dialog, holds past that dialog.
    else if (
      turnEndEvidence.has(kind) &&
      !(this.status === "ready" && this.turnEnd.armed) &&
      this.isAutoModeAtTurnEnd()
    )
      this.turnEnd.arm();
    return super.submitEvidence(kind, workingVisible, cause);
  }
  /** Claude mounts the offer only in auto mode: as launched, or as its footer shows now. */
  private isAutoModeAtTurnEnd(): boolean {
    if (this.record.claude.launch?.permissionMode === "auto") return true;
    return claudeFooterMode(cachedLiveSnapshot(this.terminal).text) === "⏵⏵ auto mode on";
  }
  /**
   * Delivered after the queued writer that found the limit has moved on, so a listener can
   * neither reenter nor stop it. Writers stop polling once the session closes, so this
   * cannot follow a close.
   */
  private reportExpiredHold(): void {
    this.emitWarningLater(turnEndHoldExpiredWarning(this.elwoodSessionId));
  }
  /** The hold reads every frame while input waits, even behind a dialog, so it knows why. */
  protected override queuedInputBlocked(): boolean {
    const held = this.turnEnd.holds();
    return super.queuedInputBlocked() || held;
  }
}

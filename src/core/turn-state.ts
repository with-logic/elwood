/**
 * Rendered-TUI turn-state watching driven by adapter screen-fact tables for
 * hook-independent turn boundaries. Frames carry the live terminal rows and
 * the OSC window title, so a width-independent title spinner can reveal a
 * turn the elided footer hides.
 * Implements PRD §5.3 and C-TURN-01 through C-TURN-05.
 */

import type { ScreenFacts } from "./screen-facts.ts";

export type TurnEdge = "started" | "ended";

// Consecutive quiet, non-blocking composer frames required to declare the resume
// transcript replay finished. The replay repaints working footers in bursts with
// brief (1-frame) quiet gaps between them; requiring several quiet frames in a row
// clears those gaps before detection resumes, so a post-replay burst can't fire a
// phantom turn. A real post-resume turn is EVIDENCE-driven and bypasses settling, so
// this only delays RENDERED detection by a few poll frames (C-TURN-03).
const quietFramesToSettle = 5;

export class TurnStateWatcher {
  private running = false;
  private hasFreshRenderedFrame: (() => boolean) | undefined;
  private bannerSeen = false;
  private armed = false;
  private replaySettling = false;
  // Consecutive quiet, non-blocking composer frames seen while settling. The resume
  // transcript replay repaints working-token footers in BURSTS with brief quiet gaps
  // between them, so a SINGLE quiet composer frame is not proof the replay finished —
  // releasing on it lets a later burst fire a phantom `started`. Require the composer
  // to stay quiet for `quietFramesToSettle` consecutive frames; any working/blocking
  // frame resets the run to 0 (C-TURN-03, real-Codex resume).
  private quietStreak = 0;
  // Progress through a CLI-announced resume load while settling. Codex 0.164.0 paints
  // "Resuming session…" above a live composer, repaints that frame several times, and
  // only then loads the conversation under a working title before going idle — and an
  // idle Codex does not repaint, so no streak may follow. Placeholder frames are never
  // quiet; once the placeholder painted (`pending`) and its load's work was seen
  // (`working`), the next quiet composer proves the load finished (C-TURN-03). Resume
  // readiness waits for the configured composer, which paints after the placeholder
  // and may follow the load, so this progress is tracked before arming too.
  private resumeLoad: "none" | "pending" | "working" = "none";
  // The last frame before arming was a quiet composer after that load: the frame that
  // released readiness can be it, and an idle CLI may never repaint.
  private quietAfterResumeLoadBeforeArm = false;

  /**
   * Watching starts only after initial readiness so startup spinners that borrow the
   * same wording (Codex MCP boot) cannot fabricate turns.
   *
   * On RESUME (C-API-28's composer-marked readiness) the session marks ready on its first
   * CONFIGURED composer frame, but the transcript replay around it repaints prior turns —
   * including footer lines the fact tables read as `working_visible`. Those flashes are
   * history, not work: emitting a started/ended pair for them fabricates a phantom turn
   * on EVERY resume (observed as one false unread per resumed conversation downstream).
   * So `arm(true)` enters a settling state that swallows rendered turn edges until the
   * replay has finished painting and the screen is genuinely idle (see
   * `observeSettlingFrame`); detection then behaves exactly like a cold start's
   * post-ready watcher. Caller submissions and native hook or transcript starts
   * remain active throughout.
   */
  arm(resumed = false): void {
    this.armed = true;
    this.replaySettling = resumed && !this.quietAfterResumeLoadBeforeArm;
    this.quietStreak = 0;
  }

  /** Unclassified repaint frames interrupt any run of quiet replay evidence (C-PTY-09). */
  interruptReplayQuietRun(): void {
    this.quietStreak = 0;
    this.quietAfterResumeLoadBeforeArm = false;
  }

  /** A native successor needs its own working frame before an idle frame can end it. */
  resetRenderedWorkForNativeStart(afterPreviousOwner?: () => boolean): void {
    this.running = false;
    if (afterPreviousOwner) this.hasFreshRenderedFrame = afterPreviousOwner;
  }

  /** Retire earlier rendered work when a queue-backed physical input is submitted. */
  submitted(hasFreshFrame: () => boolean, ignoreRetainedInterrupt: boolean): void {
    this.running = false;
    // True means a prior banner was visible OR its absence could not be proved.
    this.bannerSeen = ignoreRetainedInterrupt;
    this.replaySettling = false;
    this.hasFreshRenderedFrame = hasFreshFrame;
  }

  private canObserve(facts: ScreenFacts): boolean {
    if (!this.armed) return false;
    if (this.hasFreshRenderedFrame?.() === false) return false;
    if (this.hasFreshRenderedFrame && facts.working_visible) {
      // A banner retained alongside new work belongs to the prior rendered turn.
      this.bannerSeen = facts.interrupt_complete_visible;
      this.hasFreshRenderedFrame = undefined;
    }
    return true;
  }

  /** Adopt verified working clearance without consuming a second edge from its frame. */
  adoptWorkingClearance(facts: ScreenFacts): void {
    if (!this.canObserve(facts)) return;
    this.replaySettling = false;
    this.running = true;
    this.bannerSeen = facts.interrupt_complete_visible;
  }

  /** Consumes facts already classified from the frame (see observeRenderedFrame).
   * `evidenceRunning` — a caller submission, hook or transcript already identified the
   * running turn — also releases
   * settling: a real turn began, so the replay is over by definition, and
   * holding settling through it would swallow that turn's rendered end-edge
   * (a message drained at resume-readiness can start its spinner before any
   * quiet composer frame ever paints). */
  observe(facts: ScreenFacts, evidenceRunning = false): TurnEdge | undefined {
    if (!this.armed) {
      this.trackResumeLoad(facts);
      this.quietAfterResumeLoadBeforeArm = quietComposer(facts) && this.resumeLoad === "working";
    }
    if (!this.canObserve(facts)) return undefined;
    if (this.replaySettling) {
      if (!evidenceRunning) {
        this.observeSettlingFrame(facts);
        return undefined;
      }
      // A real turn is ALREADY running from evidence — release settling and
      // synchronize only to CURRENT rendered work. The stale resume composer
      // can remain painted briefly after caller submission, so it is not an end
      // edge until a working frame has established this turn. An interrupt
      // banner remains a valid immediate end below even without a spinner.
      this.replaySettling = false;
      this.running = facts.working_visible || facts.interrupt_complete_visible;
    }
    if (!this.running && facts.working_visible) {
      this.running = true;
      return "started";
    }
    // The end banner fires the ended edge at any width — including narrow
    // screens where the elided footer means "started" was never observed.
    if (facts.interrupt_complete_visible && !this.bannerSeen) {
      this.bannerSeen = true;
      this.hasFreshRenderedFrame = undefined;
      this.running = false;
      return "ended";
    }
    if (!facts.interrupt_complete_visible) this.bannerSeen = false;
    // A screen with neither the working token nor the composer holds state.
    // A blocking dialog also holds it: Claude's permission dialog renders a
    // "❯ 1. Yes" caret that would otherwise read as the idle composer, and a
    // false ready here would drain queued sends into the dialog.
    if (
      this.running &&
      !facts.working_visible &&
      facts.composer_visible &&
      !facts.blocking_prompt_visible
    ) {
      this.running = false;
      return "ended";
    }
    return undefined;
  }

  /**
   * Without evidence, settling releases only after the composer stays QUIET and
   * non-blocking for `quietFramesToSettle` consecutive frames — one quiet frame is not
   * enough because the replay repaints working footers in bursts with brief quiet
   * gaps, and releasing on a lone quiet frame lets the next burst fire a phantom
   * `started`. A blocking dialog's option caret is byte-identical to the composer
   * marker, so a blocking frame is NOT quiet and resets the run (matches the end-edge
   * gate, so queued sends never drain into a dialog). The CLI's resume-loading
   * placeholder is not quiet either: its repaints come BEFORE the load and replay, so
   * counting them released settling ahead of both. A quiet composer after that
   * announced load's work ends settling at once (C-TURN-03).
   */
  private observeSettlingFrame(facts: ScreenFacts): void {
    this.trackResumeLoad(facts);
    const quiet = quietComposer(facts);
    this.quietStreak = quiet ? this.quietStreak + 1 : 0;
    const loaded = quiet && this.resumeLoad === "working";
    if (loaded || this.quietStreak >= quietFramesToSettle) this.replaySettling = false;
  }

  private trackResumeLoad(facts: ScreenFacts): void {
    if (facts.resume_loading_visible && this.resumeLoad === "none") this.resumeLoad = "pending";
    if (facts.working_visible && this.resumeLoad === "pending") this.resumeLoad = "working";
  }
}

/** An idle, non-blocking composer that is not the CLI's resume-loading placeholder. */
function quietComposer(facts: ScreenFacts): boolean {
  return (
    facts.composer_visible &&
    !facts.working_visible &&
    !facts.blocking_prompt_visible &&
    !facts.resume_loading_visible
  );
}

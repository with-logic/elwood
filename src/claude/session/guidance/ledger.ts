/**
 * Hold Claude's Stop for queued guidance using only owned writes and authenticated hook
 * decisions (PRD §6.5, C-HOOK-24). A tool boundary delivers allowed guidance in the current
 * turn. Guidance still queued at Stop runs as a new turn. The hold ends on completion,
 * rejection, expired input, a settled idle composer or the queued turn's hang limit.
 * An accepted successor retires the hold without making the session ready.
 */
import { type DeadlineClock, deadlineClock } from "../../../core/timers.ts";
import { AcceptedPrompts, PromptGuidance } from "./accepted.ts";

/** How long input Elwood wrote may go unheard: its hook fires ~130 ms after the Enter. */
export const unheardInputLimitMs = 2_000;
/** The longest a `Stop` is held with neither the queued turn's `Stop` nor an idle composer. */
export const queuedTurnHangLimitMs = 120_000;

/** What a hold waits on: allowed guidance still queued, a handler still screening, or a write. */
export type GuidanceHold = "queued" | "screening" | "unheard";
/** What ended a hold when neither the next `Stop` nor Claude's idle composer did. */
export type GuidanceRelease = "blocked" | "unheard" | "hung";
/** The caller handler's answer to one main `UserPromptSubmit`. Call it exactly once. */
type SubmitAnswer = (blocked: boolean) => void;

/** A ledger that is disposed when `closing` aborts, including when it already has. */
export function openGuidanceLedger(
  closing: AbortSignal,
  release: (cause: GuidanceRelease) => void,
  clock: DeadlineClock = deadlineClock,
): ClaudeGuidanceLedger {
  const ledger = new ClaudeGuidanceLedger(release, clock);
  closing.addEventListener("abort", () => ledger.dispose(), { once: true });
  if (closing.aborted) ledger.dispose();
  return ledger;
}

export class ClaudeGuidanceLedger {
  private readonly accepted = new AcceptedPrompts();
  private turn = new PromptGuidance();
  private held: { readonly ended: string; queued?: string } | undefined;
  private disposed = false;
  /** Allowed guidance starts the held `Stop`'s queued turn; later allows wait behind it. */
  private queuedTurnAllowed = false;
  /** When each input write still waiting for its hook happened, oldest first; none is stale. */
  private readonly unheardWriteTimesMs: number[] = [];
  private hangTimer: unknown;
  private unheardTimer: unknown;
  private readonly release: (cause: GuidanceRelease) => void;
  private readonly clock: DeadlineClock;

  constructor(release: (cause: GuidanceRelease) => void, clock: DeadlineClock) {
    this.release = release;
    this.clock = clock;
  }

  captureEarlierStop(id: string | undefined) {
    return this.accepted.captureEarlierStop(id);
  }

  /** An allow precedes Claude receiving the answer. Wait for work under a new prompt ID. */
  get awaitingQueuedTurn(): boolean {
    return this.held !== undefined && this.held.queued === undefined;
  }

  get queuedTurnPromptId(): string | undefined {
    return this.held?.queued;
  }

  observeMainPreToolUse(promptId: string | undefined): void {
    if (
      this.held &&
      this.queuedTurnAllowed &&
      promptId !== undefined &&
      promptId !== this.held.ended
    )
      this.held.queued ??= promptId;
  }

  /** Elwood submitted input inside a Claude turn: the prompt that started it, or guidance. */
  written(): void {
    this.pruneUnheard();
    this.unheardWriteTimesMs.push(this.clock.now());
  }

  /** Reserve a main prompt or attach guidance to its owner before listeners run. */
  heard(promptId: string | undefined): SubmitAnswer | undefined {
    if (this.disposed) return undefined;
    this.unheardWriteTimesMs.shift();
    const submit = this.held ? undefined : this.accepted.captureSubmit(promptId);
    if (submit) {
      return (blocked) => {
        const next = submit(blocked);
        if (next) this.replaceTurn(next);
      };
    }
    if (promptId === undefined) return undefined;
    // An exact match for a pending successor takes precedence over the held turn.
    const owner = this.accepted.pendingGuidance(promptId) ?? this.turn;
    owner.screening++;
    return (blocked) => {
      owner.screening--;
      if (blocked) {
        if (owner === this.turn) this.settle("blocked");
      } else if (owner === this.turn && this.held && !this.queuedTurnAllowed) {
        this.queuedTurnAllowed = true;
      } else owner.queued = true;
    };
  }

  /** A tool finished: Claude delivers allowed guidance before its next model request. */
  toolBoundary(): void {
    this.turn.queued = false;
  }

  /**
   * Records an unblocked `Stop`, and holds it while guidance is queued behind its turn. A `Stop`
   * without a prompt ID, from a CLI that does not name its turns, is never held.
   */
  holdStop(promptId: string | undefined): GuidanceHold | undefined {
    this.clearTimers();
    this.pruneUnheard();
    const queued = this.turn.queued;
    const hold = queued ? "queued" : this.undecided();
    if (this.disposed || promptId === undefined || hold === undefined) {
      this.reset();
      return undefined;
    }
    this.held = { ended: promptId };
    this.queuedTurnAllowed = queued;
    this.turn.queued = false;
    this.hangTimer = this.clock.setTimer(() => this.end("hung"), queuedTurnHangLimitMs);
    this.expireUnheard();
    return hold;
  }

  /** Claude's idle composer ends a hold unless guidance is undecided; returns what it waits on. */
  holdRenderedEnd(): GuidanceHold | undefined {
    if (!this.held) return undefined;
    this.pruneUnheard();
    const undecided = this.undecided();
    if (undecided === undefined) this.reset();
    return undecided;
  }

  /** Stop every timer when the session closes; a later `Stop` holds nothing. */
  dispose(): void {
    this.disposed = true;
    this.accepted.dispose();
    this.unheardWriteTimesMs.length = 0;
    this.replaceTurn(new PromptGuidance());
  }

  private undecided(): GuidanceHold | undefined {
    if (this.turn.screening > 0) return "screening";
    return this.unheardWriteTimesMs.length > 0 ? "unheard" : undefined;
  }

  private settle(cause: "blocked" | "unheard"): void {
    this.pruneUnheard();
    if (this.held && !this.queuedTurnAllowed && this.undecided() === undefined) this.end(cause);
    else this.expireUnheard();
  }

  /** While a `Stop` is held, settle again when the oldest unheard write passes its limit. */
  private expireUnheard(): void {
    const oldest = this.unheardWriteTimesMs[0];
    this.clock.clearTimer(this.unheardTimer);
    if (!this.held || oldest === undefined) return;
    const delayMs = oldest + unheardInputLimitMs - this.clock.now();
    this.unheardTimer = this.clock.setTimer(() => this.settle("unheard"), delayMs);
  }

  private end(cause: GuidanceRelease): void {
    this.reset();
    this.release(cause);
  }

  private reset(): void {
    this.accepted.end();
    this.replaceTurn(new PromptGuidance());
  }

  /** Replacing a turn retires its hold without a readiness signal. */
  private replaceTurn(turn: PromptGuidance): void {
    this.turn = turn;
    this.clearTimers();
    this.held = undefined;
    this.queuedTurnAllowed = false;
  }

  private pruneUnheard(): void {
    const times = this.unheardWriteTimesMs;
    const now = this.clock.now();
    while (times[0] !== undefined && now - times[0] >= unheardInputLimitMs) times.shift();
  }

  private clearTimers(): void {
    this.clock.clearTimer(this.hangTimer);
    this.clock.clearTimer(this.unheardTimer);
  }
}

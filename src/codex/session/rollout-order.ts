/** Reconcile immediately delivered submit hooks with the polled rollout order (PRD §7A.3). */
import type { CodexRolloutBoundary } from "../transcript/turn-end.ts";

export class CodexRolloutOrder {
  activeTurnId: string | undefined;
  // Late hooks can trail multiple completed turns; retain only recent native IDs.
  private readonly retired: string[] = [];
  rolloutStarted = false;
  awaitingFreshWorking = false;
  private earlierTurnId: string | undefined;
  private generation = 0;

  hasRetired(turnId: string): boolean {
    return this.retired.includes(turnId);
  }

  acceptsStopTurn(turnId: string): boolean {
    return (
      !this.hasRetired(turnId) &&
      (this.activeTurnId === undefined || turnId === this.activeTurnId)
    );
  }

  observeSubmit(turnId: string): void {
    if (this.rolloutStarted) {
      this.earlierTurnId = this.activeTurnId;
      this.awaitingFreshWorking = true;
    }
    this.activeTurnId = turnId;
    this.rolloutStarted = false;
  }

  retire(): void {
    if (this.activeTurnId !== undefined) {
      this.retired.push(this.activeTurnId);
      if (this.retired.length > 64) this.retired.shift();
    }
    this.activeTurnId = undefined;
    this.earlierTurnId = undefined;
    this.awaitingFreshWorking = false;
    this.rolloutStarted = false;
  }

  /** Update the relative hook/rollout position and report whether this boundary owns status. */
  observeBoundary({ turnId, type }: CodexRolloutBoundary): boolean {
    const startsTurn = type === "task_started";
    // The hook can identify B before this reader reaches A's start and end.
    const waitingForHookTurn = this.activeTurnId !== undefined && !this.rolloutStarted;
    if (waitingForHookTurn && this.activeTurnId !== turnId) {
      this.awaitingFreshWorking = true;
      if (startsTurn) this.earlierTurnId = turnId;
      else if (turnId === this.earlierTurnId) this.earlierTurnId = undefined;
      this.generation++;
      return false;
    }
    if (startsTurn) {
      if (this.rolloutStarted && this.activeTurnId === turnId) return false;
      this.activeTurnId = turnId;
      this.earlierTurnId = undefined;
      this.rolloutStarted = true;
    } else if (turnId !== this.activeTurnId) return false;
    this.generation++;
    return true;
  }

  scanSupersedesFrame(
    kind: "rendered_turn_started" | "rendered_turn_ended",
    scan: () => void,
  ): boolean {
    // A terminal repaint can precede the next regular transcript poll.
    const generation = this.generation;
    const previousTurnId = this.activeTurnId;
    scan();
    if (this.earlierTurnId !== undefined) return true;
    const scannedBoundary = generation !== this.generation;
    // Even after the earlier end commits, its trailing idle frame can arrive late.
    if (kind === "rendered_turn_started" && (!scannedBoundary || this.rolloutStarted))
      this.awaitingFreshWorking = false;
    if (this.awaitingFreshWorking) return true;
    if (!scannedBoundary) return false;
    const replacedTurn = previousTurnId !== undefined && previousTurnId !== this.activeTurnId;
    return !this.rolloutStarted || kind === "rendered_turn_started" || replacedTurn;
  }
}

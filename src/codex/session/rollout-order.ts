/** Reconcile immediately delivered submit hooks with the polled rollout order (PRD §7A.3). */
import { type CodexRolloutBoundary, rolloutBoundaryPhase } from "../transcript/turn-end.ts";

export class CodexRolloutOrder {
  activeTurnId: string | undefined;
  endedTurnId: string | undefined;
  rolloutStarted = false;
  hasSeenBoundary = false;
  awaitingFreshWorking = false;
  private earlierTurnId: string | undefined;
  private generation = 0;

  get readingEarlierTurn(): boolean {
    return this.earlierTurnId !== undefined;
  }

  acceptsStopTurn(turnId: string): boolean {
    return (
      turnId !== this.endedTurnId &&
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
    this.endedTurnId = this.activeTurnId ?? this.endedTurnId;
    this.activeTurnId = undefined;
    this.earlierTurnId = undefined;
    this.awaitingFreshWorking = false;
    this.rolloutStarted = false;
  }

  /** Update the relative hook/rollout position and report whether this boundary owns status. */
  observeBoundary({ turnId, type }: CodexRolloutBoundary): boolean {
    this.hasSeenBoundary = true;
    const startsTurn = rolloutBoundaryPhase[type] === "start";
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
    if (this.readingEarlierTurn) return true;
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

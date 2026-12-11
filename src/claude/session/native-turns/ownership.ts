/** Track ownership of Claude's live main-session prompt IDs (PRD §5.3). */
import { maxIdentifierBytes } from "../../transcript/turn-identity.ts";

// Keep every accepted ID for replay protection. At 1 KiB per ID, the text budget is 4 MiB.
const maxNativeTurnIds = 4_096;

export class ClaudeNativeTurns {
  private readonly seen = new Set<string>();
  currentTurnId: string | undefined;
  private lastRetiredTurnId: string | undefined;
  /** The identified owner ended with guidance queued, before its successor supplied an ID. */
  private heldEndId: string | undefined;
  // A native ending can finish its owner while a different question still holds readiness.
  private endedWithOpenQuestions = false;
  private ownerGeneration = 0;
  private identifiedStarts = 0;
  private reuseGeneration = 0;

  private reportHistoryFull: (() => void) | undefined;
  constructor(reportHistoryFull?: () => void) {
    this.reportHistoryFull = reportHistoryFull;
  }

  /** True accepts new work or an untagged start, which leaves the current ID unchanged.
   * False rejects an ineligible ID. Only an accepted submit after Enter can reclaim a retired ID. */
  start(turnId: string | undefined, followsEnter = false): boolean {
    if (turnId === undefined) {
      if (this.historyFull) return false;
      if (this.currentTurnId === undefined) this.advanceOwner();
      return true;
    }
    if (this.seen.has(turnId)) {
      if (!(followsEnter && this.canReclaim(turnId))) return false;
      this.reuseGeneration += 1;
    } else if (!this.canAdmitNewId(turnId)) {
      return false;
    }
    this.seen.add(turnId);
    this.currentTurnId = turnId;
    this.identifiedStarts += 1;
    this.advanceOwner();
    return true;
  }

  ownsActiveTurn(turnId: string): boolean {
    return this.currentTurnId === turnId && !this.ownsGuidanceHold;
  }

  /** Queued guidance can finish under an unseen successor ID before any start signal identifies it. */
  canAcceptEnd(turnId: string | undefined, guidanceHeld = false): boolean {
    if (turnId === undefined)
      return !this.ownsGuidanceHold && this.lastRetiredTurnId === undefined && !this.historyFull;
    if (turnId === this.currentTurnId) return !this.ownsGuidanceHold;
    return (
      (this.currentTurnId === undefined || (this.ownsGuidanceHold && guidanceHeld)) &&
      this.canAdmitNewId(turnId)
    );
  }

  /** Keep the outgoing ID for guidance correlation, but retire every Stop consumed by the hold. */
  holdEnd(turnId: string | undefined): void {
    if (turnId !== undefined && this.canAdmitNewId(turnId)) this.seen.add(turnId);
    this.advanceOwner();
    this.heldEndId = turnId;
  }

  noteEndWithOpenQuestions(turnId: string | undefined): void {
    if (turnId !== undefined && this.ownsActiveTurn(turnId)) this.endedWithOpenQuestions = true;
  }

  get canBindToolTurn(): boolean {
    return this.currentTurnId === undefined || this.endedWithOpenQuestions;
  }

  get ownsGuidanceHold(): boolean {
    return this.heldEndId !== undefined;
  }

  /** Keep prior IDs for the session. At capacity, decline unknown IDs and rely on the TUI. */
  private canAdmitNewId(turnId: string): boolean {
    if (this.seen.has(turnId) || Buffer.byteLength(turnId) > maxIdentifierBytes) return false;
    if (!this.historyFull) return true;
    const report = this.reportHistoryFull;
    this.reportHistoryFull = undefined;
    report?.();
    return false;
  }

  isRetired(turnId: string): boolean {
    return this.currentTurnId !== turnId && this.seen.has(turnId);
  }

  canReclaim(turnId: string): boolean {
    return this.currentTurnId === undefined && this.lastRetiredTurnId === turnId;
  }

  /** Even a successor that finishes before a recovery retry invalidates that retry. */
  captureIdentifiedStart(): () => boolean {
    const starts = this.identifiedStarts;
    return () => starts === this.identifiedStarts;
  }

  /** Untagged endings own a generation. A tagged ending can wait for its ID to be bound. */
  captureEndOwner(turnId: string | undefined): () => boolean {
    const owner = this.ownerGeneration;
    const reuse = this.reuseGeneration;
    return () =>
      owner === this.ownerGeneration ||
      (turnId !== undefined && this.ownsActiveTurn(turnId) && reuse === this.reuseGeneration);
  }

  advanceOwner(): void {
    this.heldEndId = undefined;
    this.endedWithOpenQuestions = false;
    this.ownerGeneration += 1;
  }

  ended(turnId: string | undefined): void {
    const retired = turnId ?? this.heldEndId ?? this.currentTurnId;
    if (retired !== undefined && (this.seen.has(retired) || this.canAdmitNewId(retired))) {
      this.lastRetiredTurnId = retired;
      this.seen.add(retired);
    }
    this.currentTurnId = undefined;
    this.advanceOwner();
  }

  private get historyFull(): boolean {
    return this.seen.size >= maxNativeTurnIds;
  }
}

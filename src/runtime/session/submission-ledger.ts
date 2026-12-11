/** Submission identities from physical Enters and admitted native starts (C-HOOK-11/15). */
/** Internal, session-local identity. Claude prompt IDs and Codex turn IDs are
 * separate native evidence. A recovery Enter for the same paste and guidance
 * within a running turn keep the original identity. */
export type SubmissionIdentity = Readonly<{ generation: number }>;
/** An uncommitted raw Enter and the submission it would supersede. */
export type PendingRawStart = Readonly<{
  identity: SubmissionIdentity;
  predecessor: SubmissionIdentity | undefined;
}>;
type EnterWrite = () => void | Promise<void>;

export class SubmissionLedger {
  private nextGeneration = 0;
  private committed: SubmissionIdentity | undefined;
  private forwarding: SubmissionIdentity | undefined;
  private raw: PendingRawStart | undefined;
  // Guidance is still a new caller write for the legacy Stop and permission fences.
  private callerWrite = Symbol();

  /** Latest committed physical Enter or admitted native start in this live session. */
  get current(): SubmissionIdentity | undefined {
    return this.committed;
  }

  /** Available to synchronous observers during the first Enter write. */
  get pendingEnter(): SubmissionIdentity | undefined {
    return this.forwarding;
  }

  /** Admit adapter-verified native work only while its expected predecessor still owns the ledger. */
  admitNativeStart(expected: SubmissionIdentity | undefined): SubmissionIdentity | undefined {
    if (this.forwarding !== undefined || this.committed !== expected) return undefined;
    this.raw = undefined;
    this.committed = Object.freeze({ generation: ++this.nextGeneration });
    return this.committed;
  }

  owns(identity: SubmissionIdentity): boolean {
    return this.latestSubmission === identity;
  }

  get pendingRawStart(): PendingRawStart | undefined {
    return this.raw;
  }

  reserveRawStart(): PendingRawStart {
    const identity = Object.freeze({ generation: ++this.nextGeneration });
    this.raw = Object.freeze({ identity, predecessor: this.latestSubmission });
    return this.raw;
  }

  /** A late reply can only settle the reservation it captured. */
  settleRawStart(reservation: PendingRawStart, outcome: "accepted" | "cancelled"): boolean {
    if (this.raw !== reservation) return false;
    this.raw = undefined;
    if (outcome === "accepted") {
      if (reservation.predecessor !== this.latestSubmission) return false;
      this.committed = reservation.identity;
    }
    return true;
  }

  // A late physical write cannot replace an already accepted successor.
  private get latestSubmission(): SubmissionIdentity | undefined {
    if (this.forwarding && this.forwarding.generation > (this.committed?.generation ?? 0))
      return this.forwarding;
    return this.committed;
  }

  /** The physical queue serializes writes. A failed Enter retires only its reservation. */
  readonly forwardEnter = async (dispatch: EnterWrite): Promise<void> => {
    const identity = Object.freeze({ generation: ++this.nextGeneration });
    const priorRaw = this.raw;
    this.forwarding = identity;
    try {
      await dispatch();
      if (this.latestSubmission === identity) this.committed = identity;
      // Preserve a raw Enter received while this predecessor was still forwarding.
      if (this.raw === priorRaw) this.raw = undefined;
    } finally {
      this.forwarding = undefined;
    }
  };

  /** Preserve the existing caller-write boundary after the submitting Enter returns. */
  noteCallerWrite(): void {
    this.callerWrite = Symbol();
  }

  /** Remains true until the next caller write commits to this ledger. */
  captureCallerWriteFence(): () => boolean {
    const write = this.callerWrite;
    return () => this.callerWrite === write;
  }
}

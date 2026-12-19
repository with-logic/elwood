/** Submission identities from physical Enters and admitted native starts (C-HOOK-11/15). */
/** Internal, session-local identity. Claude prompt IDs and Codex turn IDs are
 * separate native evidence. A recovery Enter for the same paste and guidance
 * within a running turn keep the original identity. */
export type SubmissionIdentity = Readonly<{ generation: number }>;
type EnterWrite = () => void | Promise<void>;

export class SubmissionLedger {
  private nextGeneration = 0;
  private committed: SubmissionIdentity | undefined;
  private physicalWrite = Symbol();
  private forwarding: SubmissionIdentity | undefined;
  // Guidance is still a new caller write for the legacy Stop and permission fences.
  private callerWrite = Symbol();

  /** Current committed submission owner. Guidance that steers the active turn preserves it. */
  get current(): SubmissionIdentity | undefined {
    return this.committed;
  }

  /** The initial token covers the period before the first write. Each first Enter, including
   * steering guidance, replaces it before dispatch. A failed write restores the prior token. */
  get physicalEnterToken(): symbol {
    return this.physicalWrite;
  }

  /** A first Enter reserves a new owner only when it does not steer the active turn. */
  get pendingEnter(): SubmissionIdentity | undefined {
    return this.forwarding;
  }

  /** Admit adapter-verified native work only while its expected predecessor still owns the ledger. */
  admitNativeStart(expected: SubmissionIdentity | undefined): SubmissionIdentity | undefined {
    if (this.forwarding !== undefined || this.committed !== expected) return undefined;
    this.committed = Object.freeze({ generation: ++this.nextGeneration });
    return this.committed;
  }

  owns(identity: SubmissionIdentity): boolean {
    return (this.forwarding ?? this.committed) === identity;
  }

  /** The physical queue serializes writes. A failed Enter retires only its reservation. */
  readonly forwardEnter = async (dispatch: EnterWrite, steersActiveTurn = false): Promise<void> => {
    const previous = this.physicalWrite;
    this.physicalWrite = Symbol();
    const identity = steersActiveTurn
      ? undefined
      : Object.freeze({ generation: ++this.nextGeneration });
    this.forwarding = identity;
    try {
      await dispatch();
      if (identity) this.committed = identity;
    } catch (error) {
      this.physicalWrite = previous;
      throw error;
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

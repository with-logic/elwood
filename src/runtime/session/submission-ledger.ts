/** Shared physical submission identities and existing caller-write fences (C-HOOK-11/15). */
export type SubmissionIdentity = Readonly<{ generation: number }>;
type EnterWrite = () => void | Promise<void>;

export class SubmissionLedger {
  private nextGeneration = 0;
  private committed: SubmissionIdentity | undefined;
  private forwarding: SubmissionIdentity | undefined;
  // Guidance is still a new caller write for the legacy Stop and permission fences.
  private callerWrite = Symbol();

  /** Latest successfully forwarded physical submission in this live session. */
  get current(): SubmissionIdentity | undefined {
    return this.committed;
  }

  /** Available to synchronous observers during the first Enter write. */
  get pendingEnter(): SubmissionIdentity | undefined {
    return this.forwarding;
  }

  /** The physical queue serializes writes. A failed Enter retires only its reservation. */
  readonly forwardEnter = async (dispatch: EnterWrite): Promise<void> => {
    const identity = Object.freeze({ generation: ++this.nextGeneration });
    this.forwarding = identity;
    try {
      await dispatch();
      this.committed = identity;
    } finally {
      this.forwarding = undefined;
    }
  };

  /** Preserve the existing caller-write boundary after the submitting Enter returns. */
  noteCallerWrite(): void {
    this.callerWrite = Symbol();
  }

  captureCallerWrite(): () => boolean {
    const write = this.callerWrite;
    return () => this.callerWrite === write;
  }
}

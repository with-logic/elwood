/** Shared physical submission identities and existing caller-write fences (C-HOOK-11/15). */
/** Internal, session-local identity. Claude prompt IDs and Codex turn IDs are
 * separate native evidence. A recovery Enter for the same paste and guidance
 * within a running turn keep the original identity. */
export type SubmissionIdentity = Readonly<{ generation: number }>;
type EnterWrite = () => void | Promise<void>;
type EnterAuthority = { readonly newIdentity: boolean; readonly verify?: () => void };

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
  readonly forwardEnter = async (
    dispatch: EnterWrite,
    authority?: EnterAuthority,
  ): Promise<void> => {
    authority?.verify?.();
    if (authority && !authority.newIdentity) {
      await dispatch();
      return;
    }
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

  /** Remains true until the next caller write commits to this ledger. */
  captureCallerWriteFence(): () => boolean {
    const write = this.callerWrite;
    return () => this.callerWrite === write;
  }
}

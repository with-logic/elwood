/** Scope delayed Stop completion to its queue-backed caller submission (PRD §5.3, C-HOOK-11/15). */
import type { BeforePasteEnter } from "../../core/input/paste-guard.ts";
import { captureLiveStopInput } from "../../core/stop-input.ts";
import type { ElwoodSessionStatus } from "../../core/types.ts";
import { SubmissionLedger } from "./submission-ledger.ts";

type SubmissionSession = {
  readonly status: ElwoodSessionStatus;
  submitEvidence(kind: "caller_submitted"): unknown;
  /** An adapter that tracks input submitted inside a turn, running or blocked (Claude, C-HOOK-24). */
  noteMidTurnSubmission?(): void;
};

export class StopCompletion {
  private readonly submissionLedger: SubmissionLedger;
  private prepareReset: (() => () => void) | undefined;
  private pendingReset: (() => void) | undefined;
  private readonly session: SubmissionSession;

  constructor(session: SubmissionSession, submissionLedger = new SubmissionLedger()) {
    this.submissionLedger = submissionLedger;
    this.session = session;
  }

  /** Called after a queue-backed caller prompt's physical Enter, before the submission promise resolves. */
  readonly submitted = (): void => {
    this.submissionLedger.noteCallerWrite();
    const reset = this.pendingReset;
    this.pendingReset = undefined;
    reset?.();
    if (this.session.status === "ready") this.session.submitEvidence("caller_submitted");
    else this.session.noteMidTurnSubmission?.();
  };

  /** Recheck the originating Stop and physical generation at the first Enter. */
  captureCallerEnter(
    session: { readonly elwoodSessionId: string },
    beforeEnter: BeforePasteEnter | undefined,
  ): BeforePasteEnter | undefined {
    const ownsStop = captureLiveStopInput(session);
    if (!ownsStop) return beforeEnter;
    const isCurrent = this.captureCallerWriteFence();
    return (payload, prepared) => {
      beforeEnter?.(payload, prepared);
      if (prepared && isCurrent() && ownsStop()) prepared.enteredFromOwningStop = true;
    };
  }

  /** Capture before Enter; failed writes never commit this reset or generation. */
  readonly prepareRenderedReset = (): void => {
    this.pendingReset = this.prepareReset?.();
  };

  /** Each adapter binds its watcher before startup can release queued input. */
  bindRenderedReset(prepare: () => () => void): void {
    this.prepareReset = prepare;
  }

  /** True until a later caller write commits, even if guidance keeps its submission identity. */
  captureCallerWriteFence(): () => boolean {
    return this.submissionLedger.captureCallerWriteFence();
  }

  /** Compatibility for adapters using the pre-ledger fence name. */
  captureSubmissionGeneration(): () => boolean {
    return this.captureCallerWriteFence();
  }
}

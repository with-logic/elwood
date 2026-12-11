/** Scope delayed Stop completion to its queue-backed caller submission (PRD §5.3, C-HOOK-11/15). */
import { captureLiveStopInput } from "../../core/stop-input.ts";
import type { ElwoodSessionStatus } from "../../core/types.ts";

type SubmissionSession = {
  readonly status: ElwoodSessionStatus;
  submitEvidence(kind: "caller_submitted"): unknown;
  /** An adapter that tracks input submitted inside a turn, running or blocked (Claude, C-HOOK-24). */
  noteMidTurnSubmission?(): void;
};

export class StopCompletion {
  private generation = 0;
  private enteringFromStop = false;

  private prepareReset: (() => () => void) | undefined;
  private pendingReset: (() => void) | undefined;
  private readonly session: SubmissionSession;

  constructor(session: SubmissionSession) {
    this.session = session;
  }

  get enteredFromLiveStop(): boolean {
    return this.enteringFromStop;
  }

  /** Called after a queue-backed caller prompt's physical Enter, before the submission promise resolves. */
  readonly submitted = (): void => {
    this.generation += 1;
    const reset = this.pendingReset;
    this.pendingReset = undefined;
    reset?.();
    if (this.session.status === "ready") this.session.submitEvidence("caller_submitted");
    else this.session.noteMidTurnSubmission?.();
  };

  /** Preserve the originating Stop across queue dispatch only while that handler is still live. */
  callerEnter(
    session: { readonly elwoodSessionId: string },
    beforeEnter: ((payload: string) => void) | undefined,
  ): { beforeEnter?: (payload: string) => void } {
    const live = captureLiveStopInput(session);
    if (!live) return beforeEnter ? { beforeEnter } : {};
    return {
      beforeEnter: (payload) => {
        beforeEnter?.(payload);
        this.enteringFromStop = live();
      },
    };
  }

  /** Capture before Enter; failed writes never commit this reset or generation. */
  readonly prepareRenderedReset = (): void => {
    this.enteringFromStop = false;
    this.pendingReset = this.prepareReset?.();
  };

  /** Each adapter binds its watcher before startup can release queued input. */
  bindRenderedReset(prepare: () => () => void): void {
    this.prepareReset = prepare;
  }

  /** Capture before Stop observers: a callback can physically submit newer input. */
  captureSubmissionGeneration(): () => boolean {
    const generation = this.generation;
    return () => generation === this.generation;
  }
}

/** Park selected operations outside physical input while retaining ordering (PRD §5.9). */
import { toError } from "../errors.ts";
import type { ControlOperationKind } from "./traits.ts";
import type {
  AdmissionWrapper,
  AdmitOperation,
  ControlAdmission,
  QueuedOperation,
} from "./types.ts";

type Reservation = {
  readonly ticket: ControlAdmission;
  readonly abort: AbortController;
  ready: boolean;
};

export type WaitForComposerClearance = (
  kind: ControlOperationKind,
  signal: AbortSignal,
) => Promise<void> | undefined;

export class ControlAdmissions {
  private readonly pending = new Map<QueuedOperation, Reservation>();
  private composerWait: { operation: QueuedOperation; abort: AbortController } | undefined;
  private readonly admit: AdmitOperation | undefined;
  private readonly wake: () => void;
  private readonly fail: (operation: QueuedOperation, error: Error) => void;
  constructor(
    admit: AdmitOperation | undefined,
    wake: () => void,
    fail: (operation: QueuedOperation, error: Error) => void,
  ) {
    this.admit = admit;
    this.wake = wake;
    this.fail = fail;
  }

  get size(): number {
    return this.pending.size;
  }
  has(operation: QueuedOperation): boolean {
    return this.pending.has(operation);
  }
  waiting(operation: QueuedOperation): boolean {
    return this.pending.get(operation)?.ready === false;
  }

  get waitingForComposer(): QueuedOperation | undefined {
    return this.composerWait?.operation;
  }

  /** Allow an unchecked prompt to pass a pre-write composer wait. The waiter stays queued. */
  interruptComposerWait(reason: Error): void {
    const waiting = this.composerWait;
    this.composerWait = undefined;
    waiting?.abort.abort(reason);
  }

  /** Keep all writers outside the physical slot while the previous paste can recover. */
  prepareInput(operation: QueuedOperation, wait?: WaitForComposerClearance): boolean {
    if (!wait) return true;
    const abort = new AbortController();
    const clearance = wait(operation.kind, abort.signal);
    if (!clearance) return true;
    this.composerWait = { operation, abort };
    const finish = () => {
      if (abort.signal.aborted) return false;
      this.composerWait = undefined;
      return true;
    };
    void clearance.then(
      () => {
        if (finish()) this.wake();
      },
      (error: unknown) => {
        if (finish()) this.fail(operation, toError(error));
      },
    );
    return false;
  }

  prepare(operation: QueuedOperation): "ready" | "waiting" | "failed" {
    if (!this.admit) return "ready";
    const existing = this.pending.get(operation);
    if (existing) return existing.ready ? "ready" : "waiting";
    const abort = new AbortController();
    let ticket: ControlAdmission | undefined;
    try {
      ticket = this.admit(operation.origin, abort.signal, operation.kind);
    } catch (error) {
      const failure = toError(error);
      abort.abort(failure);
      this.fail(operation, failure);
      return "failed";
    }
    if (!ticket) return "ready";
    const reservation = { ticket, abort, ready: false };
    this.pending.set(operation, reservation);
    void ticket.ready.then(
      () => {
        if (!this.pending.has(operation)) return;
        reservation.ready = true;
        this.wake();
      },
      (error: unknown) => {
        if (!this.pending.has(operation)) return;
        const failure = toError(error);
        this.cancel(operation, failure);
        this.fail(operation, failure);
      },
    );
    return "waiting";
  }

  takeWrapper(
    operation: QueuedOperation,
    around: AdmissionWrapper | undefined,
  ): AdmissionWrapper | undefined {
    const ticket = this.pending.get(operation)?.ticket;
    this.pending.delete(operation);
    if (!ticket) return around;
    return (work, signal, origin) =>
      ticket.run(() => (around ? around(work, signal, origin) : work()), signal, origin);
  }

  cancel(operation: QueuedOperation, error: Error): void {
    if (this.composerWait?.operation === operation) {
      this.composerWait.abort.abort(error);
      this.composerWait = undefined;
    }
    const reservation = this.pending.get(operation);
    this.pending.delete(operation);
    reservation?.abort.abort(error);
  }
}

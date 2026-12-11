/** Bounds queued text waiting on an unfamiliar native target (C-API-76). */
import { runContained } from "../../core/contained.ts";
import type { WatchInputTarget } from "../../core/control-queue/types.ts";
import { elwoodError } from "../../core/errors.ts";

// Leave eight minutes after warning for the host to clear the screen.
const warnAfterMs = 2 * 60_000;
const expireAfterMs = 10 * 60_000;

/** Each queued send is timed while a settled screen leaves its target unknown. */
export class InputTargetTimeout {
  private held = false;
  private warned = false;
  private readonly pending = new Set<(held: boolean) => void>();
  private readonly warn: () => void;

  constructor(warn: () => void) {
    this.warn = warn;
  }

  /** Repeated observations of the same hold leave its running deadlines intact. */
  observe(held: boolean): void {
    if (held === this.held) return;
    this.held = held;
    this.warned = false;
    for (const update of this.pending) update(held);
  }

  hasPendingInput(): boolean {
    return this.pending.size > 0;
  }

  readonly watch: WatchInputTarget = (cancel, send) => {
    const expiry = new AbortController();
    const error = elwoodError(
      "wait_timeout",
      "Queued input expired while waiting for a recognized composer.",
    );
    const signal = cancel ? AbortSignal.any([cancel.signal, expiry.signal]) : expiry.signal;
    let warning: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;

    const update = (held: boolean) => {
      clearTimeout(warning);
      clearTimeout(deadline);
      if (!held) return;
      warning = setTimeout(() => {
        if (this.warned) return;
        this.warned = true;
        runContained(this.warn);
      }, warnAfterMs);
      deadline = setTimeout(() => expiry.abort(error), expireAfterMs);
      warning.unref?.();
      deadline.unref?.();
    };
    const cleanup = () => {
      this.pending.delete(update);
      if (this.pending.size === 0) this.warned = false;
      update(false);
    };
    this.pending.add(update);
    update(this.held);
    const result = send({
      signal,
      error: () => (cancel && signal.reason !== error ? cancel.error() : error),
    });
    void result.then(cleanup, cleanup);
    return result;
  };
}

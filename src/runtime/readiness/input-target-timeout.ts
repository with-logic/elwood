/** Warns on native composer holds and applies the configured expiry (C-API-76). */
import { runContained } from "../../core/contained.ts";
import type { WatchInputTarget } from "../../core/control-queue/types.ts";
import { elwoodError } from "../../core/errors.ts";

// Leave eight minutes after warning for native composer or draft evidence to appear.
const warnAfterMs = 2 * 60_000;
const expireAfterMs = 10 * 60_000;

export type InputTargetHold = "screen" | "draft";

const timeoutMessage = {
  screen: "Queued input expired while waiting for a recognized composer.",
  draft: "Queued input expired while waiting for Codex to repaint its draft or empty composer.",
} satisfies Record<InputTargetHold, string>;

/** Screen holds can be indefinite. Draft holds retain their deadline. */
export class InputTargetTimeout {
  private hold: InputTargetHold | undefined;
  private warned = false;
  private readonly pending = new Set<(hold?: InputTargetHold) => void>();
  private readonly warn: (hold: InputTargetHold) => void;

  constructor(warn: (hold: InputTargetHold) => void) {
    this.warn = warn;
  }

  /** Repeated observations of the same hold leave its running deadlines intact. */
  observe(hold?: InputTargetHold): void {
    if (hold === this.hold) return;
    this.hold = hold;
    this.warned = false;
    for (const update of this.pending) update(hold);
  }

  hasPendingInput(): boolean {
    return this.pending.size > 0;
  }

  readonly watch: WatchInputTarget = (cancel, send, options) => {
    const expiry = new AbortController();
    const signal = cancel ? AbortSignal.any([cancel.signal, expiry.signal]) : expiry.signal;
    let warning: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;

    const update = (hold?: InputTargetHold) => {
      clearTimeout(warning);
      clearTimeout(deadline);
      if (hold === undefined) return;
      warning = setTimeout(() => {
        if (this.warned) return;
        this.warned = true;
        runContained(() => this.warn(hold));
      }, warnAfterMs);
      warning.unref?.();
      if (hold !== "screen" || options?.inputTargetTimeout !== "never") {
        deadline = setTimeout(
          () => expiry.abort(elwoodError("wait_timeout", timeoutMessage[hold])),
          expireAfterMs,
        );
        deadline.unref?.();
      }
    };
    const cleanup = () => {
      this.pending.delete(update);
      if (this.pending.size === 0) this.warned = false;
      update();
    };
    this.pending.add(update);
    update(this.hold);
    const result = send({
      signal,
      error: () =>
        cancel && signal.reason !== expiry.signal.reason ? cancel.error() : signal.reason,
    });
    void result.then(cleanup, cleanup);
    return result;
  };
}

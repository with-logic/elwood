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
  private draftPending = false;
  private forceableScreen = false;
  private readonly warned = new Set<InputTargetHold>();
  private readonly pending = new Set<(hold?: InputTargetHold) => void>();
  private readonly warn: (hold: InputTargetHold) => void;

  constructor(warn: (hold: InputTargetHold) => void) {
    this.warn = warn;
  }

  /** A send keeps its deadline while the hold and evidence yield the same requirement. */
  observe(hold?: InputTargetHold, { draftPending = false, forceableScreen = false } = {}): void {
    if (
      hold === this.hold &&
      draftPending === this.draftPending &&
      forceableScreen === this.forceableScreen
    )
      return;
    if (hold !== this.hold) this.warned.clear();
    this.hold = hold;
    this.draftPending = draftPending;
    this.forceableScreen = forceableScreen;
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
    let activeHold: InputTargetHold | undefined;

    const clear = () => {
      clearTimeout(warning);
      clearTimeout(deadline);
    };
    const update = (observed?: InputTargetHold) => {
      let hold = observed;
      if (observed === "screen" && this.forceableScreen && options?.inputTarget === "force")
        hold = this.draftPending ? "draft" : undefined;
      if (hold === activeHold) return;
      activeHold = hold;
      clear();
      if (hold === undefined) return;
      warning = setTimeout(() => {
        if (this.warned.has(hold)) return;
        this.warned.add(hold);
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
      if (this.pending.size === 0) this.warned.clear();
      clear();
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

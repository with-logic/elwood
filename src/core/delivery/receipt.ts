/** Settle one send's delivery receipt and publish it once the send resolves (PRD §5.4, C-API-73). */
import { runContained } from "../contained.ts";
import { outsideStopInput } from "../stop-input.ts";
import type { ElwoodDeliveryOutcome, ElwoodDeliveryUnconfirmedReason } from "./types.ts";

/** How long a tracked send waits for its native submit hook after it resolves. */
const deliveryTimeoutMs = 15_000;

/** The `unconfirmed` outcome for `reason`. */
export const unconfirmed = (reason: ElwoodDeliveryUnconfirmedReason): ElwoodDeliveryOutcome => ({
  outcome: "unconfirmed",
  reason,
});

/**
 * The prompt ledger tracks and settles the receipt; the send's own promise decides when, or
 * whether, it is published. The first outcome wins, and a rejected send publishes nothing.
 * `sending` holds any outcome until the send resolves. `sent` publishes the held outcome, or
 * the first one to arrive before the timeout. `finished` ignores everything after that.
 */
export class DeliveryReceipt {
  private readonly publish: (outcome: ElwoodDeliveryOutcome) => void;
  private readonly timeoutMs: number;
  private outcome: ElwoodDeliveryOutcome | undefined;
  private tracking: "unavailable" | "awaiting-enter" | "tracked" = "unavailable";
  private phase: "sending" | "sent" | "finished" = "sending";
  private deadlineAtMs: number | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(publish: (outcome: ElwoodDeliveryOutcome) => void, timeoutMs = deliveryTimeoutMs) {
    this.publish = publish;
    this.timeoutMs = timeoutMs;
  }

  /** A forwarded paste can still get its first physical Enter from recovery. */
  expectEnter(): void {
    this.tracking = "awaiting-enter";
  }

  /** Once an owned Enter reaches the PTY, a matching hook can settle the receipt. */
  track(): void {
    if (this.expired()) {
      this.settle(this.deadlineOutcome());
      return;
    }
    this.tracking = "tracked";
  }

  /** The ledger lost this draft, so no later hook can claim it. */
  retire(): void {
    this.settle(unconfirmed(this.tracking === "tracked" ? "unattributed" : "untracked"));
  }

  /** Record the send's outcome unless one is already recorded; it publishes once `sent`. */
  settle(outcome: ElwoodDeliveryOutcome): void {
    if (this.phase === "finished") return;
    this.outcome ??= this.expired() ? this.deadlineOutcome() : outcome;
    this.flush();
  }

  /** Follow the original send result and publish only after the returned promise resolves. */
  publishAfter(sent: Promise<void>): Promise<void> {
    return sent.then(
      () => queueMicrotask(() => this.resolved()),
      (error: unknown) => {
        this.finish();
        throw error;
      },
    );
  }

  private resolved(): void {
    this.phase = "sent";
    if (this.tracking === "unavailable") this.outcome ??= unconfirmed("untracked");
    if (this.outcome) {
      this.flush();
      return;
    }
    this.deadlineAtMs = performance.now() + this.timeoutMs;
    this.timer = setTimeout(() => this.settle(this.deadlineOutcome()), this.timeoutMs);
    this.timer.unref();
  }

  private expired(): boolean {
    return this.deadlineAtMs !== undefined && performance.now() >= this.deadlineAtMs;
  }

  private deadlineOutcome(): ElwoodDeliveryOutcome {
    return unconfirmed(this.tracking === "tracked" ? "timeout" : "untracked");
  }

  private flush(): void {
    const outcome = this.outcome;
    if (this.phase !== "sent" || !outcome) return;
    this.finish();
    // A hook settles the receipt while it associates the send, before it publishes that
    // send's user_message. Publishing a microtask later keeps the receipt after the activity.
    outsideStopInput(() => queueMicrotask(() => runContained(() => this.publish(outcome))));
  }

  private finish(): void {
    this.phase = "finished";
    clearTimeout(this.timer);
  }
}

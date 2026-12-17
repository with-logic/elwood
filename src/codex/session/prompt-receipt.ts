/** Per-send native acceptance boundary for Codex sendPrompt (PRD §5.3/§5.4). */
import { once } from "node:events";
import { DeliveryReceipt, unconfirmed } from "../../core/delivery/receipt.ts";
import type { ElwoodDeliveryOutcome } from "../../core/delivery/types.ts";
import type { BeforePasteEnter } from "../../core/input/paste-guard.ts";
import { digestPrompt } from "../../core/input/prompt-digest.ts";
import { normalizeCodexPastedPayload } from "../input-text.ts";

/** Five seconds tolerates a busy CLI while surfacing a missed Enter in both warning and receipt. */
export const codexPromptConfirmationMs = 5_000;

export class CodexPromptReceipt extends DeliveryReceipt {
  private readonly closing: AbortSignal;
  private readonly captureExpiry: (receipt: DeliveryReceipt, digest: string) => () => void;
  private digest = "";
  private readonly done = new AbortController();
  private delivered = false;
  private untracked = false;
  private nativeMatch = false;
  private confirmationTimer?: NodeJS.Timeout;

  constructor(
    publish: (outcome: ElwoodDeliveryOutcome) => void,
    closing: AbortSignal,
    captureExpiry: (receipt: DeliveryReceipt, digest: string) => () => void,
  ) {
    super((outcome) => {
      try {
        publish(outcome);
      } finally {
        this.untracked = outcome.outcome === "unconfirmed" && outcome.reason === "untracked";
        if (outcome.outcome === "delivered" || (this.untracked && this.nativeMatch)) this.accept();
      }
    });
    this.closing = closing;
    this.captureExpiry = captureExpiry;
  }

  /** Carry this receipt through the originating paste, including across Stop callbacks. */
  capture(before: BeforePasteEnter | undefined): BeforePasteEnter {
    return (payload, prepared) => {
      before?.(payload, prepared);
      if (prepared) {
        prepared.normalizedPromptDigest ??= digestPrompt(normalizeCodexPastedPayload(payload));
        this.digest = prepared.normalizedPromptDigest;
        prepared.acceptance = this;
      }
    };
  }

  /** Arm only the prompt that reached Enter, independent of how many calls were enqueued. */
  submitted(): void {
    if (this.closing.aborted || this.done.signal.aborted) {
      this.wakeQueue();
      return;
    }
    this.closing.addEventListener("abort", this.wakeQueue, { once: true });
    const expire = this.captureExpiry(this, this.digest);
    this.confirmationTimer = setTimeout(() => {
      this.settle(unconfirmed("timeout"));
      expire();
      this.wakeQueue();
    }, codexPromptConfirmationMs);
    this.confirmationTimer.unref();
  }

  /** A physical match also admits the next write when public tracking is unavailable. */
  confirmNative(): void {
    this.nativeMatch = true;
    if (this.untracked) this.accept();
  }

  private accept(): void {
    this.delivered = true;
    this.wakeQueue();
  }

  private readonly wakeQueue = (): void => {
    clearTimeout(this.confirmationTimer);
    this.closing.removeEventListener("abort", this.wakeQueue);
    this.done.abort();
  };

  /** Early untracked/unattributed receipts do not authorize a successor write. */
  async accepted(signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted();
    if (!this.done.signal.aborted) await once(this.done.signal, "abort", { signal });
    signal.throwIfAborted();
    return this.delivered;
  }
}

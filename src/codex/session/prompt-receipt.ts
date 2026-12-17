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
        if (outcome.outcome === "delivered") {
          this.delivered = true;
          this.wakeQueue();
        }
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
    if (this.closing.aborted) {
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

/** Per-send native acceptance boundary for Codex sendPrompt (PRD §5.3/§5.4). */
import { once } from "node:events";
import type { BeforePasteEnter } from "../input/paste-guard.ts";
import { DeliveryReceipt, unconfirmed } from "./receipt.ts";
import type { ElwoodDeliveryOutcome } from "./types.ts";

/** The Codex prompt-start warning and explicit prompt receipt share the physical Enter deadline. */
export const codexPromptConfirmationMs = 5_000;

export class CodexPromptReceipt extends DeliveryReceipt {
  private readonly closing: AbortSignal;
  private readonly expireDraft: (receipt: DeliveryReceipt) => void;
  private readonly done = new AbortController();
  private delivered = false;
  private confirmationTimer?: NodeJS.Timeout;

  constructor(
    publish: (outcome: ElwoodDeliveryOutcome) => void,
    closing: AbortSignal,
    expireDraft: (receipt: DeliveryReceipt) => void,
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
    this.expireDraft = expireDraft;
  }

  /** Carry this receipt through the originating paste, including across Stop callbacks. */
  capture(before: BeforePasteEnter | undefined): BeforePasteEnter {
    return (payload, prepared) => {
      if (prepared) prepared.codexPromptReceipt = this;
      before?.(payload, prepared);
    };
  }

  /** Arm only the prompt that reached Enter, independent of how many calls were enqueued. */
  submitted(): void {
    if (this.closing.aborted) {
      this.wakeQueue();
      return;
    }
    this.closing.addEventListener("abort", this.wakeQueue, { once: true });
    this.confirmationTimer = setTimeout(() => {
      this.settle(unconfirmed("timeout"));
      this.expireDraft(this);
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

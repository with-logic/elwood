/** Per-send native acceptance boundary for Codex sendPrompt (PRD §5.3/§5.4). */
import { once } from "node:events";
import { DeliveryReceipt, unconfirmed } from "../../core/delivery/receipt.ts";
import type { ElwoodDeliveryOutcome } from "../../core/delivery/types.ts";
import type { BeforePasteEnter } from "../../core/input/paste-guard.ts";
import { digestPrompt } from "../../core/input/prompt-digest.ts";
import { normalizeCodexPastedPayload } from "../input-text.ts";
import { codexPasteHint } from "./expired-prompts.ts";

/** Five seconds tolerates a busy CLI while surfacing a missed Enter in both warning and receipt. */
export const codexPromptConfirmationMs = 5_000;

type CaptureExpiry = (
  receipt: DeliveryReceipt,
  digest: string,
  hint: ReturnType<typeof codexPasteHint>,
) => () => void;

export class CodexPromptReceipt extends DeliveryReceipt {
  private readonly closing: AbortSignal;
  private readonly captureExpiry: CaptureExpiry;
  private digest = "";
  private hint = codexPasteHint("");
  private readonly done = new AbortController();
  private delivered = false;
  private recovery: "pending" | "eligible" | "revoked" = "pending";
  onConfirmed: (() => void) | undefined;
  private confirmationTimer?: NodeJS.Timeout;

  constructor(
    publish: (outcome: ElwoodDeliveryOutcome) => void,
    closing: AbortSignal,
    captureExpiry: CaptureExpiry,
  ) {
    super((outcome) => {
      try {
        publish(outcome);
      } finally {
        if (outcome.outcome === "delivered") this.confirmNative();
      }
    });
    this.closing = closing;
    this.captureExpiry = captureExpiry;
  }

  readonly canRecover = (): boolean => this.recovery === "eligible";
  readonly revokeRecovery = (): void => {
    this.recovery = "revoked";
  };

  override publishAfter(sent: Promise<void>): Promise<void> {
    return super.publishAfter(
      sent.then(() => {
        if (this.recovery === "pending") this.recovery = "eligible";
      }),
    );
  }

  /** Carry this receipt through the originating paste, including across Stop callbacks. */
  capture(before: BeforePasteEnter | undefined): BeforePasteEnter {
    return (payload, prepared) => {
      before?.(payload, prepared);
      if (prepared) {
        prepared.normalizedPromptDigest ??= digestPrompt(normalizeCodexPastedPayload(payload));
        this.digest = prepared.normalizedPromptDigest;
        this.hint = codexPasteHint(payload);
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
    const expire = this.captureExpiry(this, this.digest, this.hint);
    this.confirmationTimer = setTimeout(() => {
      this.settle(unconfirmed("timeout"));
      expire();
      this.wakeQueue();
    }, codexPromptConfirmationMs);
    this.confirmationTimer.unref();
  }

  /** A physical match also admits the next write when public tracking is unavailable. */
  confirmNative(): void {
    if (this.done.signal.aborted) return;
    this.delivered = true;
    this.onConfirmed?.();
    this.wakeQueue();
  }

  private readonly wakeQueue = (): void => {
    this.onConfirmed = undefined;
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

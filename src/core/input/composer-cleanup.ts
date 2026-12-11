/** Deferred draft cleanup owns a safe queue boundary, never caller-owned edits (PRD §5.3, C-API-56). */

import { runContained } from "../contained.ts";
import {
  type InputTerminal,
  resizeWriteGuard,
  throwIfInputAborted,
  waitForInput,
  writeUnsafe,
} from "./abort.ts";

import {
  type ComposerDraft,
  type ConsumedProof,
  clearOwnedComposer,
  clearUntrackedComposer,
  type EmptyComposerObserver,
} from "./clear-ack.ts";
import { unsafeWriteRetryMs } from "./constants.ts";
import type { StagedDraftState } from "./paste-guard.ts";

const owners = new WeakMap<InputTerminal, ComposerCleanup>();
/** Register ComposerCleanup before staging `text`; unregistered terminals record no ownership. */
export function stageComposer(terminal: InputTerminal, text = ""): AbortSignal | undefined {
  return owners.get(terminal)?.stage(text);
}
/** Mark submission after staging; this is also a no-op without prior registration. */
export function submittedComposer(terminal: InputTerminal): void {
  owners.get(terminal)?.submitted();
}
/** Clear only the original held draft. Caller-owned text needs no cleanup. */
export function rejectHeldComposer(
  terminal: InputTerminal,
  proof: (() => StagedDraftState) | undefined,
): void {
  owners.get(terminal)?.rejectHeld(proof);
}
/**
 * Mark awaited input's physical Enter; its draft stays owned until consumption is verified.
 * `consumed` lets later cleanup release that draft without clear keys once it holds.
 */
export function enteredComposer(terminal: InputTerminal, consumed?: ConsumedProof): void {
  owners.get(terminal)?.entered(consumed);
}

/** Session cleanup waits for finalizers. Direct callers can only attempt a best-effort clear. */
export async function requestComposerCleanup(
  terminal: InputTerminal,
  blocked?: () => boolean,
): Promise<void> {
  const owner = owners.get(terminal);
  return owner ? owner.defer() : await clearUntrackedComposer(terminal, blocked);
}

export class ComposerCleanup {
  private draft: ComposerDraft | undefined;
  private staged: string | undefined;
  private baseline: AbortSignal;
  private stagedGeneration: AbortSignal | undefined;
  private readonly terminal: InputTerminal;
  private readonly blocked: () => boolean;
  private readonly closing: AbortSignal;
  private readonly rawInputSignal: () => AbortSignal;
  private readonly observeEmpty: EmptyComposerObserver;
  private readonly captureRenderProgress: () => () => boolean;
  private readonly onCleared: (() => void) | undefined;
  /** Register this owner before any stage/submit hooks or queued operation. */
  constructor(
    terminal: InputTerminal,
    blocked: () => boolean,
    closing: AbortSignal,
    rawInputSignal: () => AbortSignal,
    observeEmpty: EmptyComposerObserver,
    captureRenderProgress: () => () => boolean,
    onCleared?: () => void,
  ) {
    this.terminal = terminal;
    this.blocked = blocked;
    this.closing = closing;
    this.rawInputSignal = rawInputSignal;
    this.observeEmpty = observeEmpty;
    this.captureRenderProgress = captureRenderProgress;
    this.onCleared = onCleared;
    this.baseline = rawInputSignal();
    owners.set(terminal, this);
    closing.addEventListener("abort", () => this.abandon(), { once: true });
  }

  /** Staged input a dialog can hold until its Enter or abandonment (C-ATTN-09); "" for an image. */
  get unsubmittedText(): string | undefined {
    return this.staged;
  }

  stage(text: string): AbortSignal {
    this.staged = text;
    this.stagedGeneration = this.rawInputSignal();
    if (this.stagedGeneration === this.baseline)
      this.draft ??= { rawInputSignal: this.stagedGeneration, pending: false };
    return this.stagedGeneration;
  }
  submitted(): void {
    // Only an uninterrupted submission establishes a fresh composer after raw edits.
    if (this.stagedGeneration === this.rawInputSignal()) this.baseline = this.stagedGeneration;
    this.abandon();
  }
  entered(consumed?: ConsumedProof): void {
    this.staged = undefined;
    if (this.draft && consumed) this.draft.consumed = consumed;
  }
  abandon(): void {
    this.staged = undefined;
    this.stagedGeneration = undefined;
    this.draft = undefined;
  }
  rejectHeld(proof: (() => StagedDraftState) | undefined): void {
    if (!proof) {
      this.abandon();
      return;
    }
    const rawInputSignal = this.rawInputSignal();
    this.draft ??= { rawInputSignal, pending: true };
    this.draft.rawInputSignal = rawInputSignal;
    this.draft.heldProof = proof;
  }
  defer(): void {
    this.staged = undefined;
    if (this.reconcileDraftOwnership()) this.draft!.pending = true;
  }

  /** Preparation may cancel before work; once invoked exactly once, work owns its task lifetime. */
  async run(work: () => Promise<void>, preparationSignal: AbortSignal): Promise<void> {
    await this.flush(preparationSignal);
    throwIfInputAborted(preparationSignal);
    try {
      await work();
    } catch (error) {
      this.defer();
      const sameResize = resizeWriteGuard(this.terminal);
      if (
        this.reconcileDraftOwnership() &&
        !(await writeUnsafe(this.terminal, { blocked: this.blocked }, this.closing)) &&
        sameResize()
      ) {
        try {
          await this.releaseOrClear();
        } catch {
          /* The next operation must retry or reject. */
        }
      }
      throw error;
    }
  }

  private reconcileDraftOwnership(): boolean {
    if (this.closing.aborted || this.draft?.rawInputSignal.aborted) this.draft = undefined;
    return this.draft !== undefined;
  }

  private async flush(signal: AbortSignal): Promise<void> {
    while (this.reconcileDraftOwnership() && this.draft!.pending) {
      const observe = AbortSignal.any([signal, this.closing, this.draft!.rawInputSignal]);
      try {
        const sameResize = resizeWriteGuard(this.terminal);
        if (
          !(await writeUnsafe(this.terminal, { blocked: this.blocked }, observe)) &&
          sameResize()
        ) {
          await this.releaseOrClear(observe);
          break;
        }
        await waitForInput(unsafeWriteRetryMs, observe);
      } catch (error) {
        if (this.reconcileDraftOwnership()) throw error;
      }
    }
    throwIfInputAborted(signal);
    throwIfInputAborted(this.closing);
  }

  private async releaseOrClear(preparationSignal = this.closing): Promise<void> {
    if (!this.reconcileDraftOwnership()) return;
    const draft = this.draft!;
    if (!draft.consumed?.())
      await clearOwnedComposer(
        this.terminal,
        this.blocked,
        this.observeEmpty,
        AbortSignal.any([preparationSignal, this.closing, draft.rawInputSignal]),
        this.captureRenderProgress,
        draft.heldProof,
      );
    this.release(draft);
  }

  private release(draft: ComposerDraft): void {
    if (this.draft !== draft) return;
    this.draft = undefined;
    if (this.onCleared) runContained(this.onCleared);
  }
}

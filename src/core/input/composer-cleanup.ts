/** Deferred draft cleanup owns a safe queue boundary, never caller-owned edits (PRD §5.3, C-API-56). */

import { runContained } from "../contained.ts";
import { elwoodError } from "../errors.ts";
import {
  clearStagedComposer,
  type InputTerminal,
  resizeWriteGuard,
  throwIfInputAborted,
  waitForInput,
  writeUnsafe,
} from "./abort.ts";

import { clearAndObserveComposer, type EmptyComposerObserver } from "./clear-ack.ts";
import { unsafeWriteRetryMs } from "./constants.ts";

const owners = new WeakMap<InputTerminal, ComposerCleanup>();
/** The awaited writer's acceptance check, read when cleanup runs: fresh empty input after Enter. */
type ConsumedProof = () => boolean;
type Draft = { readonly rawInputSignal: AbortSignal; pending: boolean; consumed?: ConsumedProof };

/** Register ComposerCleanup before staging `text`; unregistered terminals record no ownership. */
export function stageComposer(terminal: InputTerminal, text = ""): AbortSignal | undefined {
  return owners.get(terminal)?.stage(text);
}
/** Mark submission after staging; this is also a no-op without prior registration. */
export function submittedComposer(terminal: InputTerminal): void {
  owners.get(terminal)?.submitted();
}
/** A lost paste must never clear the newly observed composer. */
export function abandonComposer(terminal: InputTerminal): void {
  owners.get(terminal)?.abandon();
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
  if (owner) return owner.defer();
  const sameResize = resizeWriteGuard(terminal);
  if (!(await writeUnsafe(terminal, { blocked: () => blocked?.() === true })) && sameResize())
    await clearStagedComposer(terminal);
}

export class ComposerCleanup {
  private draft: Draft | undefined;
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

  /** Taken input needs no clear keys, which no fresh frame could confirm on empty input. */
  private async releaseOrClear(preparationSignal = this.closing): Promise<void> {
    if (!this.reconcileDraftOwnership()) return;
    const draft = this.draft!;
    if (draft.consumed?.()) this.release(draft);
    else await this.clear(draft, preparationSignal);
  }

  private async clear(draft: Draft, preparationSignal: AbortSignal): Promise<void> {
    const signal = AbortSignal.any([preparationSignal, this.closing, draft.rawInputSignal]);
    try {
      await clearAndObserveComposer(
        this.terminal,
        this.blocked,
        this.observeEmpty,
        signal,
        this.captureRenderProgress,
      );
    } catch {
      throwIfInputAborted(signal);
      throw elwoodError("wait_timeout", "Could not clear the staged composer draft.");
    }
    this.release(draft);
  }

  private release(draft: Draft): void {
    if (this.draft !== draft) return;
    this.draft = undefined;
    if (this.onCleared) runContained(this.onCleared);
  }
}

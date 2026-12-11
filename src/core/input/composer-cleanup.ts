/** Deferred draft cleanup owns a safe queue boundary, never caller-owned edits (PRD §5.3, C-API-56). */

import { runContained } from "../contained.ts";
import { elwoodError } from "../errors.ts";
import {
  type InputTerminal,
  resizeWriteGuard,
  throwIfInputAborted,
  waitForInput,
  writeUnsafe,
} from "./abort.ts";
import {
  type CaptureModalEscape,
  type EmptyComposerObserver,
  prepareComposerClear,
} from "./clear-ack.ts";
import {
  type ConsumedProof,
  composerOwners,
  type ComposerDraft as Draft,
} from "./composer-owner.ts";
import { unsafeWriteRetryMs } from "./constants.ts";

export {
  enteredComposer,
  requestComposerCleanup,
  stageComposer,
  submittedComposer,
} from "./composer-owner.ts";

export class ComposerCleanup {
  private draft: Draft | undefined;
  private staged: string | undefined;
  private baseline: AbortSignal;
  private stagedGeneration: AbortSignal | undefined;
  private readonly terminal: InputTerminal;
  private readonly writeBlocked: () => boolean;
  private readonly closing: AbortSignal;
  private readonly rawInputSignal: () => AbortSignal;
  private readonly acknowledgeClear: (signal: AbortSignal) => Promise<void>;
  private readonly onCleared: (() => void) | undefined;
  private readonly captureModalEscape: CaptureModalEscape | undefined;
  constructor(
    terminal: InputTerminal,
    blocked: () => boolean,
    closing: AbortSignal,
    rawInputSignal: () => AbortSignal,
    observeEmpty: EmptyComposerObserver,
    captureRenderProgress: () => () => boolean,
    onCleared?: () => void,
    writeBlocked = blocked,
    captureModalEscape?: CaptureModalEscape,
  ) {
    this.terminal = terminal;
    this.writeBlocked = writeBlocked;
    this.closing = closing;
    this.rawInputSignal = rawInputSignal;
    this.acknowledgeClear = prepareComposerClear(
      terminal,
      blocked,
      observeEmpty,
      captureRenderProgress,
      writeBlocked,
    );
    this.onCleared = onCleared;
    this.captureModalEscape = captureModalEscape;
    this.baseline = rawInputSignal();
    composerOwners.set(terminal, this);
    closing.addEventListener(
      "abort",
      () => {
        this.draft = undefined;
      },
      { once: true },
    );
  }
  /** Staged input a dialog can hold until its Enter or abandonment (C-ATTN-09); "" for an image. */
  get unsubmittedText(): string | undefined {
    return this.staged;
  }

  /** A cancelled paste can still be in the native composer after a dialog closes. */
  get hasOwnedStagedInput(): boolean {
    const draft = this.draft;
    return (
      this.staged !== undefined ||
      (draft?.emptyAfterHold !== undefined && !draft.rawInputSignal.aborted)
    );
  }

  get ownsStagedAttachment(): boolean {
    return this.staged === "" && this.draft?.rawInputSignal.aborted === false;
  }
  retainUnverifiedDraft(cleared: () => boolean): void {
    if (this.draft) this.draft.emptyAfterHold ??= cleared;
  }
  noteCallerInput(input: string | Uint8Array, next: AbortSignal): void {
    const draft = this.draft;
    if (!draft) return;
    const canRetainModalEscapeCleanup =
      this.staged !== undefined && !draft.rawInputSignal.aborted && !draft.emptyAfterHold;
    if (!canRetainModalEscapeCleanup) return;
    const emptyAfterHold = this.captureModalEscape?.(input);
    if (!emptyAfterHold) return;
    // Cleanup retains its reservation. The separate Enter check still needs the original draft.
    draft.rawInputSignal = next;
    draft.emptyAfterHold = emptyAfterHold;
  }

  stage(text: string): AbortSignal {
    this.staged = text;
    this.stagedGeneration = this.rawInputSignal();
    if (this.stagedGeneration === this.baseline)
      this.draft ??= { rawInputSignal: this.stagedGeneration, pending: false };
    return this.stagedGeneration;
  }
  submitted(): void {
    this.staged = undefined;
    // Only an uninterrupted submission establishes a fresh composer after raw edits.
    if (this.stagedGeneration === this.rawInputSignal()) this.baseline = this.stagedGeneration;
    this.stagedGeneration = undefined;
    this.draft = undefined;
  }
  entered(consumed?: ConsumedProof): void {
    this.staged = undefined;
    if (this.draft && consumed) this.draft.consumed = consumed;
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
        !(await writeUnsafe(this.terminal, { blocked: this.writeBlocked }, this.closing)) &&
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
          !(await writeUnsafe(this.terminal, { blocked: this.writeBlocked }, observe)) &&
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
    if (draft.emptyAfterHold) {
      if (!draft.emptyAfterHold())
        throw elwoodError("wait_timeout", "Cancelled draft still needs an empty composer.");
      this.baseline = draft.rawInputSignal;
    } else if (!draft.consumed?.()) {
      await this.acknowledgeClear(
        AbortSignal.any([preparationSignal, this.closing, draft.rawInputSignal]),
      );
    }
    if (this.draft !== draft) return;
    this.draft = undefined;
    if (this.onCleared) runContained(this.onCleared);
  }
}

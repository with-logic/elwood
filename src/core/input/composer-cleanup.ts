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
  type ModalEscapeClearance,
  prepareComposerClear,
} from "./clear-ack.ts";
import { type ConsumedProof, composerOwners } from "./composer-owner.ts";
import { unsafeWriteRetryMs } from "./constants.ts";
import { recoverPaintedDraft, waitForDraftPaint } from "./owned-draft-paint.ts";
import type { NativePromptQueue } from "./paste-guard.ts";

export {
  enteredComposer,
  requestComposerCleanup,
  stageComposer,
  submittedComposer,
} from "./composer-owner.ts";

type Draft = {
  rawInputSignal: AbortSignal;
  pending: boolean;
  text: string;
  consumed?: ConsumedProof;
  emptyAfterEscape?: ModalEscapeClearance;
};
export class ComposerCleanup {
  private draft: Draft | undefined;
  private queue: NativePromptQueue | undefined;
  private staged: string | undefined;
  private baseline: AbortSignal;
  private stagedGeneration: AbortSignal | undefined;
  private readonly terminal: InputTerminal;
  private readonly closing: AbortSignal;
  private readonly rawInputSignal: () => AbortSignal;
  private readonly writeBlocked: () => boolean;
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
    writeBlocked: (text?: string) => boolean = blocked,
    captureModalEscape?: CaptureModalEscape,
  ) {
    this.terminal = terminal;
    this.closing = closing;
    this.rawInputSignal = rawInputSignal;
    this.writeBlocked = () =>
      (this.queue !== undefined && !this.queue.cleared() && !this.queue.stillVisible()) ||
      writeBlocked(this.draft?.text);
    this.acknowledgeClear = prepareComposerClear(
      terminal,
      blocked,
      () => (this.queue?.cleared() ? this.queue : observeEmpty()),
      captureRenderProgress,
      this.writeBlocked,
    );
    this.onCleared = onCleared;
    this.captureModalEscape = captureModalEscape;
    this.baseline = rawInputSignal();
    composerOwners.set(terminal, this);
    closing.addEventListener(
      "abort",
      () => {
        this.draft = undefined;
        this.queue = undefined;
      },
      { once: true },
    );
  }
  get unsubmittedText(): string | undefined {
    return this.staged;
  }
  get hasStagedInput(): boolean {
    const draft = this.draft;
    return (
      this.staged !== undefined ||
      (draft?.emptyAfterEscape !== undefined && !draft.rawInputSignal.aborted)
    );
  }
  get holdsInput(): boolean {
    const writing = this.staged !== undefined || this.stagedGeneration?.aborted === false;
    return writing || this.draft?.rawInputSignal.aborted === false;
  }
  noteCallerInput(input: string | Uint8Array, next: AbortSignal): void {
    const draft = this.draft;
    if (!draft) return;
    const canRetainModalEscapeCleanup =
      this.staged !== undefined && !draft.rawInputSignal.aborted && !draft.emptyAfterEscape;
    if (!canRetainModalEscapeCleanup) return;
    const emptyAfterEscape = this.captureModalEscape?.(input);
    if (!emptyAfterEscape) return;
    // Only the cleanup reservation survives. The staged Enter still sees raw revocation.
    draft.rawInputSignal = next;
    draft.emptyAfterEscape = emptyAfterEscape;
  }
  stage(text: string, queue?: NativePromptQueue): AbortSignal {
    this.queue = queue;
    this.staged = text;
    this.stagedGeneration = this.rawInputSignal();
    if (queue || this.stagedGeneration === this.baseline) {
      if (this.draft) this.draft.text = text;
      else this.draft = { rawInputSignal: this.stagedGeneration, pending: false, text };
    }
    return this.stagedGeneration;
  }
  submitted(): void {
    this.queue = undefined;
    this.staged = undefined;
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
    this.stagedGeneration = undefined;
    if (this.reconcileDraftOwnership()) this.draft!.pending = true;
  }
  async run(work: () => Promise<void>, preparationSignal: AbortSignal): Promise<void> {
    const cleared =
      this.queue && (() => !this.reconcileDraftOwnership() || this.queue?.cleared() !== false);
    await waitForDraftPaint(cleared, preparationSignal, (signal) => this.flush(signal));
    this.queue = undefined;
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
        await recoverPaintedDraft(this.queue, this.closing, this.releaseOrClear.bind(this));
      }
      throw error;
    }
  }
  private reconcileDraftOwnership(): boolean {
    if (this.closing.aborted || this.draft?.rawInputSignal.aborted)
      this.queue = this.draft = undefined;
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
  private async releaseOrClear(preparationSignal: AbortSignal): Promise<void> {
    if (!this.reconcileDraftOwnership()) return;
    const draft = this.draft!;
    if (draft.emptyAfterEscape) {
      if (!draft.emptyAfterEscape.isCleared())
        throw elwoodError("wait_timeout", "Cancelled draft still needs an empty composer.");
      this.baseline = draft.rawInputSignal;
    } else if (!(draft.consumed?.() || this.queue?.cleared())) {
      const signal = AbortSignal.any([preparationSignal, this.closing, draft.rawInputSignal]);
      await this.acknowledgeClear(signal);
      this.queue?.onErased?.();
    }
    if (this.draft !== draft) return;
    this.draft = undefined;
    if (this.onCleared) runContained(this.onCleared);
  }
}

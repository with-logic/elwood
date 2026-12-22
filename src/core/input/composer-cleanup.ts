/** Deferred draft cleanup owns a safe queue boundary, never caller-owned edits (PRD §5.3, C-API-56). */
import { runContained } from "../contained.ts";
import { elwoodError } from "../errors.ts";
import { type InputTerminal, resizeWriteGuard, throwIfInputAborted, writeUnsafe } from "./abort.ts";
import {
  type CaptureModalEscape,
  type EmptyComposerObserver,
  type ModalEscapeClearance,
  prepareComposerClear,
} from "./clear-ack.ts";
import { type ConsumedProof, composerOwners } from "./composer-owner.ts";
import { flushPendingDraft, recoverPaintedDraft, waitForDraftPaint } from "./owned-draft-paint.ts";
import type { ExplicitDraftPaint, NativePromptQueue } from "./paste-guard.ts";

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
  paint?: ExplicitDraftPaint;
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
  private readonly acknowledgeClear: ReturnType<typeof prepareComposerClear>;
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
    this.writeBlocked = () => {
      const paint = this.draft?.paint ?? this.queue;
      return (
        (paint !== undefined && !paint.cleared() && !paint.stillVisible()) ||
        writeBlocked(this.draft?.text)
      );
    };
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
    const escaped = draft?.emptyAfterEscape !== undefined && !draft.rawInputSignal.aborted;
    return this.staged !== undefined || escaped;
  }
  get holdsInput(): boolean {
    const writing = this.staged !== undefined || this.stagedGeneration?.aborted === false;
    return writing || this.draft?.rawInputSignal.aborted === false;
  }
  noteCallerInput(input: string | Uint8Array, next: AbortSignal): void {
    this.queue?.noteCallerDiscard?.(input, next);
    const { draft, staged } = this;
    if (!draft) return;
    const keep = staged !== undefined && !draft.rawInputSignal.aborted && !draft.emptyAfterEscape;
    if (!keep) return;
    const emptyAfterEscape = this.captureModalEscape?.(input);
    if (!emptyAfterEscape) return;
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
  requireDraftPaint(paint: ExplicitDraftPaint): void {
    if (this.draft) this.draft.paint = paint;
  }
  get waitsForDraftPaint(): boolean {
    return this.draft?.paint !== undefined;
  }
  async run(work: () => Promise<void>, preparationSignal: AbortSignal): Promise<void> {
    const waitForPaint = this.queue || this.waitsForDraftPaint;
    const cleared = () => !this.waitsForDraftPaint && this.queue?.cleared() !== false;
    await waitForDraftPaint(waitForPaint ? cleared : undefined, preparationSignal, (signal) =>
      flushPendingDraft(
        signal,
        this.closing,
        () =>
          this.reconcileDraftOwnership() && this.draft?.pending
            ? this.draft.rawInputSignal
            : undefined,
        this.tryRelease.bind(this),
      ),
    );
    if (this.queue?.retainedAfterTimeout) this.submitted();
    else this.queue = undefined;
    throwIfInputAborted(preparationSignal);
    try {
      await work();
    } catch (error) {
      if (this.queue?.retainedAfterTimeout) throw error;
      this.defer();
      if (this.draft)
        await recoverPaintedDraft(
          this.draft.paint ?? this.queue,
          this.closing,
          this.tryRelease.bind(this),
        );
      throw error;
    }
  }
  private reconcileDraftOwnership(): boolean {
    if (this.closing.aborted || this.draft?.rawInputSignal.aborted) {
      this.draft = undefined;
      if (!this.queue?.submitted) this.queue = undefined;
    }
    return this.draft !== undefined;
  }
  private async tryRelease(signal: AbortSignal): Promise<boolean> {
    const sameResize = resizeWriteGuard(this.terminal);
    if ((await writeUnsafe(this.terminal, { blocked: this.writeBlocked }, signal)) || !sameResize())
      return false;
    await this.releaseOrClear(signal);
    return true;
  }
  private async releaseOrClear(preparationSignal: AbortSignal): Promise<void> {
    if (!this.reconcileDraftOwnership()) return;
    const draft = this.draft!;
    if (draft.emptyAfterEscape) {
      if (!draft.emptyAfterEscape.isCleared())
        throw elwoodError("wait_timeout", "Cancelled draft still needs an empty composer.");
      this.baseline = draft.rawInputSignal;
    } else if (!(draft.consumed?.() || this.queue?.cleared() || draft.paint?.cleared())) {
      const signal = AbortSignal.any([preparationSignal, this.closing, draft.rawInputSignal]);
      await this.acknowledgeClear(signal, draft.paint);
      this.queue?.onErased?.();
    }
    if (this.draft !== draft) return;
    this.draft = undefined;
    if (this.onCleared) runContained(this.onCleared);
  }
}

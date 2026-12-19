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
    writeBlocked: (text?: string) => boolean = blocked,
    captureModalEscape?: CaptureModalEscape,
  ) {
    this.terminal = terminal;
    this.writeBlocked = () => writeBlocked(this.draft?.text);
    this.closing = closing;
    this.rawInputSignal = rawInputSignal;
    this.acknowledgeClear = prepareComposerClear(
      terminal,
      blocked,
      observeEmpty,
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
      },
      { once: true },
    );
  }
  /** Staged input a dialog can hold until its Enter or abandonment (C-ATTN-09); "" for an image. */
  get unsubmittedText(): string | undefined {
    return this.staged;
  }
  /** A cancelled paste can still be in the native composer after a dialog closes. */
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
  stage(text: string): AbortSignal {
    this.staged = text;
    this.stagedGeneration = this.rawInputSignal();
    if (this.stagedGeneration === this.baseline) {
      if (this.draft) this.draft.text = text;
      else this.draft = { rawInputSignal: this.stagedGeneration, pending: false, text };
    }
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
    this.stagedGeneration = undefined;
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
    if (draft.emptyAfterEscape) {
      if (!draft.emptyAfterEscape.isCleared())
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

/**
 * Codex image attachment: Codex ingests an interactive image only from the OS
 * clipboard via Ctrl+V (it reads `public.tiff` off the macOS NSPasteboard), so
 * Elwood snapshots the clipboard TEXT once (only text is captured), then for each
 * image sets it + Ctrl+V + waits for the `[Image #N]` chip, then restores the text
 * snapshot. A process-wide lock protects each uninterrupted segment. When the
 * input target disappears, Elwood restores the original text before releasing
 * the lock and waiting for a native composer. Implements PRD §5.3 (C-API-46).
 */

import { ElwoodError, elwoodError } from "../../core/errors.ts";
import {
  type AttachTerminal,
  attachUnsafe,
  type BlockedGuard,
  type ChipWaitOptions,
  type ComposerImageChipCountReader,
  trySendObservedImage,
  waitForImageChip,
  waitUntilAttachSafe,
} from "../../core/images/chip-wait.ts";
import { requestComposerCleanup } from "../../core/input/composer-cleanup.ts";
import { throwIfImageOwnerRevoked } from "../../core/input/submission-writes.ts";
import {
  clipboardImageSupported,
  restoreClipboardText,
  setClipboardImage,
  snapshotClipboardText,
} from "./clipboard.ts";
import { withClipboardLock } from "./clipboard-lock.ts";

const CTRL_V = "\u0016"; // Ctrl+V triggers Codex clipboard-image paste
const chipWait: ChipWaitOptions = { settleMs: 200, timeoutMs: 10_000, pollMs: 100 };

/**
 * Attaches images via the clipboard in safe segments under a process-wide lock,
 * restoring the original text after each segment (best-effort). Rejects with
 * `unsupported_platform` on non-macOS BEFORE touching the clipboard, and with
 * `image_attach_failed`/`invalid_image` on a snapshot/set/confirm failure; the
 * caller then submits no text. A detected permanent render failure rejects with
 * `image_attach_failed` immediately, without awaiting the confirmation timeout.
 * Each Ctrl+V requires a safe input target (C-API-37/46/76).
 */
export async function attachCodexImages(
  terminal: AttachTerminal,
  paths: readonly string[],
  signal: AbortSignal,
  blocked?: BlockedGuard,
  onRestoreFailed?: () => void,
  composer?: ComposerImageChipCountReader,
): Promise<void> {
  if (!clipboardImageSupported())
    throw elwoodError("unsupported_platform", "Codex image attachment requires macOS.");
  const progress: AttachProgress = { next: 0, placed: false, staged: false, composer };
  try {
    while (progress.next < paths.length) {
      await waitUntilAttachSafe(terminal, blocked, signal);
      // Drop a revoked waiter. An acquired lease still owns its read and restoration.
      const owner = throwIfImageOwnerRevoked(signal);
      const waiting = owner ? AbortSignal.any([signal, owner]) : signal;
      await withClipboardLock(
        async () => {
          if (await attachUnsafe(terminal, blocked, signal)) return;
          await attachUnderLock(terminal, paths, progress, signal, blocked, onRestoreFailed);
        },
        {
          signal: waiting,
          error: () => elwoodError("image_attach_failed", "Image attach aborted."),
        },
      );
    }
  } catch (error) {
    // Request cleanup after the clipboard finalizer has settled.
    if (progress.staged) await requestComposerCleanup(terminal, blocked);
    throw error;
  }
}

type AttachProgress = {
  readonly composer: ComposerImageChipCountReader | undefined;
  next: number;
  placed: boolean;
  staged: boolean;
  originalClipboard?: string;
};

async function attachUnderLock(
  terminal: AttachTerminal,
  paths: readonly string[],
  progress: AttachProgress,
  signal: AbortSignal,
  blocked: BlockedGuard | undefined,
  onRestoreFailed: (() => void) | undefined,
): Promise<void> {
  // Snapshot BEFORE mutating; a snapshot failure rejects here so we never
  // overwrite then "restore" an empty string over the user's clipboard.
  const originalClipboard = progress.originalClipboard ?? (await snapshotClipboardText());
  progress.originalClipboard = originalClipboard;
  let clipboardMayHaveChanged = false;
  try {
    while (progress.next < paths.length) {
      if ((await attachUnsafe(terminal, blocked, signal)) || blocked?.()) return;
      throwIfImageOwnerRevoked(signal);
      const remaining = progress.next === 0 ? paths.slice(1) : [];
      try {
        await setClipboardImage(paths[progress.next]!, remaining, progress.next);
      } catch (error) {
        // A failed load precedes clipboard mutation. Earlier placements still need restoration.
        const loadFailed = error instanceof ElwoodError && error.code === "invalid_image";
        if (!loadFailed) clipboardMayHaveChanged = true;
        else if (progress.placed)
          throw elwoodError("image_attach_failed", error.message, error.details);
        throw error;
      }
      clipboardMayHaveChanged = true;
      // A dialog can interrupt after placement and force a retry before the first Ctrl+V.
      progress.placed = true;
      const { composer, next } = progress;
      const before = await trySendObservedImage(terminal, CTRL_V, blocked, signal, composer, next);
      if (before === undefined) return;
      progress.staged = true;
      await waitForImageChip(terminal, before, signal, chipWait);
      progress.next += 1;
    }
  } finally {
    // An unfamiliar target releases the lock after restoring any mutation.
    if (clipboardMayHaveChanged) await restoreAfterAttach(originalClipboard, onRestoreFailed);
  }
}

async function restoreAfterAttach(
  prior: string,
  onRestoreFailed: (() => void) | undefined,
): Promise<void> {
  try {
    if (!(await restoreClipboardText(prior))) onRestoreFailed?.();
  } catch {
    // A throwing warning sink cannot change the attachment outcome.
  }
}

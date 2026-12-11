/**
 * Codex image attachment: Codex ingests an interactive image only from the OS
 * clipboard via Ctrl+V (it reads `public.tiff` off the macOS NSPasteboard), so
 * Elwood snapshots the clipboard TEXT once (only text is captured), then for each
 * image sets it + Ctrl+V + waits for the `[Image #N]` chip, then restores the text
 * snapshot. macOS-only, and
 * the whole transaction holds a process-wide clipboard lock so concurrent Codex
 * sessions cannot cross-attach. Implements PRD §5.3 (C-API-46).
 */

import { elwoodError } from "../../core/errors.ts";
import {
  type AttachTerminal,
  attachUnsafe,
  type BlockedGuard,
  type ChipWaitOptions,
  trySendObservedImage,
  waitForImageChip,
  waitUntilAttachSafe,
} from "../../core/images/chip-wait.ts";
import { requestComposerCleanup } from "../../core/input/composer-cleanup.ts";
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
 * Attaches every image via the clipboard under a process-wide lock, restoring
 * the user's clipboard text afterward (best-effort). Rejects with
 * `unsupported_platform` on non-macOS BEFORE touching the clipboard, and with
 * `image_attach_failed`/`invalid_image` on a snapshot/set/confirm failure; the
 * caller then submits no text. A detected permanent render failure rejects with
 * `image_attach_failed` immediately, without awaiting the confirmation timeout.
 * The Ctrl+V is held while a blocking dialog is on
 * screen so it never confirms a dialog (C-API-37/46).
 */
export async function attachCodexImages(
  terminal: AttachTerminal,
  paths: readonly string[],
  signal: AbortSignal,
  blocked?: BlockedGuard,
  onRestoreFailed?: () => void,
): Promise<void> {
  if (!clipboardImageSupported())
    throw elwoodError("unsupported_platform", "Codex image attachment requires macOS.");
  const progress = { next: 0, staged: false };
  try {
    while (progress.next < paths.length) {
      await waitUntilAttachSafe(terminal, blocked, signal);
      await withClipboardLock(
        async () => {
          if (await attachUnsafe(terminal, blocked, signal)) return;
          await attachUnderLock(terminal, paths, progress, signal, blocked, onRestoreFailed);
        },
        { signal, error: () => elwoodError("image_attach_failed", "Image attach aborted.") },
      );
    }
  } catch (error) {
    // Request cleanup after the clipboard finalizer has settled.
    if (progress.staged) await requestComposerCleanup(terminal, blocked);
    throw error;
  }
}

async function attachUnderLock(
  terminal: AttachTerminal,
  paths: readonly string[],
  progress: { next: number; staged: boolean },
  signal: AbortSignal,
  blocked: BlockedGuard | undefined,
  onRestoreFailed: (() => void) | undefined,
): Promise<void> {
  // Snapshot BEFORE mutating; a snapshot failure rejects here so we never
  // overwrite then "restore" an empty string over the user's clipboard.
  const priorClipboard = await snapshotClipboardText();
  let changed = false;
  try {
    while (progress.next < paths.length) {
      if ((await attachUnsafe(terminal, blocked, signal)) || blocked?.()) return;
      changed = true;
      await setClipboardImage(paths[progress.next]!);
      const before = await trySendObservedImage(terminal, CTRL_V, blocked, signal);
      if (before === undefined) return;
      progress.staged = true;
      await waitForImageChip(terminal, before, signal, chipWait);
      progress.next += 1;
    }
  } finally {
    // An unfamiliar target releases the lock after restoring any mutation.
    if (changed) await restoreAfterAttach(priorClipboard, onRestoreFailed);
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

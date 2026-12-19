/** Observe native image-chip increases before the caption (PRD §5.3, C-API-44/45/46/56/80). */

import { elwoodError } from "../errors.ts";
import { type InputTerminal, resizeWriteGuard, writeUnsafe } from "../input/abort.ts";
import { stageComposer } from "../input/composer-cleanup.ts";
import { unsafeWriteRetryMs } from "../input/constants.ts";
import { noteSubmissionWrite, throwIfImageOwnerRevoked } from "../input/submission-writes.ts";

/** The terminal surface an attach needs: send bytes and read the rendered screen. */
export type AttachTerminal = Required<Pick<InputTerminal, "settled" | "renderFailed">> &
  Pick<InputTerminal, "xterm"> & {
    sendInput(data: string): void | Promise<void>;
    snapshot(): { readonly text: string };
  };

/** True when the current input target cannot safely receive an image (C-API-37/76). */
export type BlockedGuard = () => boolean;

/** Verified prompt chips, or undefined for an unrecognized composer (C-API-80). */
export type ComposerImageChipCountReader = {
  readonly count: () => number | undefined;
  /** Watch a submitted draft until it visibly clears. Caller input can revoke
   * even an observed clearance. Release the watch on paste failure or after the wait. */
  readonly observeClearance: () =>
    | { readonly isCurrent: () => boolean; readonly release: () => void }
    | undefined;
};

type UncheckedBaseline = {
  readonly read: () => number | undefined;
  readonly count: number;
  readonly source: "composer" | "visible";
  readonly clearance: ReturnType<ComposerImageChipCountReader["observeClearance"]>;
};

/**
 * Observe received output and wait for dialogs before an image key. Capture the
 * visible baseline immediately before paste. A hidden draft that reappears can
 * contribute an older chip. An aborted attachment signal or permanent render
 * failure rejects with `image_attach_failed`. Codex must release its clipboard lease.
 */
export async function sendObservedImage(
  terminal: AttachTerminal,
  data: string,
  blocked: BlockedGuard | undefined,
  signal: AbortSignal,
  composer?: ComposerImageChipCountReader,
  index = 0,
): Promise<number | UncheckedBaseline> {
  for (;;) {
    const before = await trySendObservedImage(terminal, data, blocked, signal, composer, index);
    if (before !== undefined) return before;
    await delay(unsafeWriteRetryMs);
  }
}

/** Attempt one physical image write so a blocked Codex send can release its clipboard lease. */
export async function trySendObservedImage(
  terminal: AttachTerminal,
  data: string,
  blocked: BlockedGuard | undefined,
  signal: AbortSignal,
  composer?: ComposerImageChipCountReader,
  index = 0,
): Promise<number | UncheckedBaseline | undefined> {
  const sameResize = resizeWriteGuard(terminal);
  if (await attachUnsafe(terminal, blocked, signal)) return undefined;
  // When unchecked input pastes onto an unknown surface, keep the existing
  // visible count as its baseline. Only a verified composer can confirm it.
  const known = composer?.count();
  const count = known ?? imageChipCount(terminal.snapshot().text);
  if (!sameResize() || blocked?.()) return undefined;
  assertAttachNotAbortedOrRenderFailed(terminal, signal);
  throwIfImageOwnerRevoked(signal);
  noteSubmissionWrite(signal, "paste", stageComposer(terminal));
  const before: UncheckedBaseline | undefined = composer && {
    read: composer.count,
    count: Math.max(count, index),
    source: known === undefined ? "visible" : "composer",
    clearance: known && index === 0 ? composer.observeClearance() : undefined,
  };
  try {
    await terminal.sendInput(data);
    return before ?? count;
  } catch (error) {
    before?.clearance?.release();
    throw error;
  }
}

/**
 * Wait for a safe image target while observing received output. An aborted attachment
 * signal or permanent render failure rejects with `image_attach_failed`.
 */
export async function waitUntilAttachSafe(
  terminal: AttachTerminal,
  blocked: BlockedGuard | undefined,
  signal: AbortSignal,
): Promise<void> {
  while (await attachUnsafe(terminal, blocked, signal)) await delay(unsafeWriteRetryMs);
}

/** One observation of everything received: true while an image key must wait. */
export async function attachUnsafe(
  terminal: AttachTerminal,
  blocked: BlockedGuard | undefined,
  signal: AbortSignal,
): Promise<boolean> {
  assertAttachNotAbortedOrRenderFailed(terminal, signal);
  throwIfImageOwnerRevoked(signal);
  const unsafe = await writeUnsafe(
    terminal,
    blocked === undefined ? undefined : { blocked },
    signal,
  );
  assertAttachNotAbortedOrRenderFailed(terminal, signal);
  throwIfImageOwnerRevoked(signal);
  return unsafe;
}

function assertAttachNotAbortedOrRenderFailed(terminal: AttachTerminal, signal: AbortSignal): void {
  if (signal.aborted) throw elwoodError("image_attach_failed", "Image attach aborted.");
  if (terminal.renderFailed)
    throw elwoodError(
      "image_attach_failed",
      "Image attach cannot observe a failed terminal render.",
    );
}

export type ChipWaitOptions = {
  readonly settleMs: number;
  readonly timeoutMs: number;
  readonly pollMs: number;
};

// A marker on an ordinary assistant or tool output line is not a prompt (C-API-44/45/46).
const promptLine = /^[^\S\r\n]*[›»❯]/;
const chip = /\[Image #\d+\]/g;

/** Counts `[Image #N]` chips on visible prompt-glyph rows, including history. */
export function imageChipCount(text: string): number {
  return text
    .split("\n")
    .filter((line) => promptLine.test(line))
    .reduce((sum, line) => sum + (line.match(chip)?.length ?? 0), 0);
}

function requiredBaseline(before: number | UncheckedBaseline): number {
  if (typeof before === "number") return before;
  return before.clearance?.isCurrent() ? 0 : before.count;
}

/**
 * Resolves once the chip count rises above `before`; rejects with
 * `image_attach_failed` on the confirmation timeout or an aborted signal, so an
 * unconfirmed attach never silently degrades to a text-only turn. A detected permanent
 * render failure rejects immediately with that error rather than awaiting the timeout.
 */
export async function waitForImageChip(
  terminal: AttachTerminal,
  before: number | UncheckedBaseline,
  signal: AbortSignal,
  options: ChipWaitOptions,
): Promise<void> {
  const ordinary = typeof before === "number";
  let maximum: number | null = null;
  try {
    await delay(options.settleMs);
    const attempts = Math.max(1, Math.ceil(options.timeoutMs / options.pollMs));
    for (let i = 0; i < attempts; i++) {
      assertAttachNotAbortedOrRenderFailed(terminal, signal);
      const count = ordinary ? imageChipCount(terminal.snapshot().text) : before.read();
      if (count !== undefined) {
        if (count > requiredBaseline(before)) return;
        maximum = Math.max(maximum ?? 0, count);
      }
      await delay(options.pollMs);
    }
    const details = ordinary
      ? {}
      : {
          baselineSource: before.clearance?.isCurrent() ? "cleared" : before.source,
          maxComposerChips: maximum,
        };
    throw elwoodError(
      "image_attach_failed",
      "Image attach was not confirmed before the timeout.",
      details,
    );
  } finally {
    if (!ordinary) before.clearance?.release();
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

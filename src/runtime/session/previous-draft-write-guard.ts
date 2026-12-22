/** Verify both physical writes when an unconfirmed Enter releases the next text send (C-API-73). */
import { controlOperationTraits } from "../../core/control-queue/traits.ts";
import type { MessageWriteGuard, QueuedOperation } from "../../core/control-queue/types.ts";
import { elwoodError } from "../../core/errors.ts";
import { throwIfInputAborted } from "../../core/input/abort.ts";
import { requireComposerDraftPaint } from "../../core/input/composer-owner.ts";
import type { NativeComposerInput, PreparedPaste } from "../../core/input/paste-guard.ts";
import { digestPrompt } from "../../core/input/prompt-digest.ts";
import { RenderWakeup } from "../../core/input/render-wakeup.ts";
import { captureNativePaintGeneration, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";

export const composerClearanceTimeoutMs = 15_000;
const previousDraftDidNotClear = "The previous message draft did not clear.";
const draftClearanceHelp =
  " Check the composer. If a draft remains, submit or clear it before retrying.";

export function needsFreshComposer({ kind, attach, origin }: QueuedOperation): boolean {
  return (
    kind === "forced_prompt" ||
    controlOperationTraits[kind].submitMode === "command" ||
    attach !== undefined ||
    (origin.kind === "caller" && origin.awaitInputConsumption === true)
  );
}

/** Text that can look the same after terminal whitespace normalization is ambiguous. */
export function visibleDraftIdentity(text: string): string {
  return digestPrompt(text.replace(/\r\n?/g, "\n").replaceAll("\t", " ").trim());
}

export type SuccessorProof = {
  readonly isStaged: () => boolean;
  readonly observePaste: () => void;
  readonly deferCleanupOnFailure: (work: () => Promise<void>) => Promise<void>;
};

export function prepareSuccessorProof(
  terminal: ElwoodTerminal,
  composer: () => NativeComposerInput,
  isEmpty: () => boolean,
  predecessor: { readonly identity: string | undefined; readonly cleared: () => boolean },
  text: string,
  marker: string | undefined,
): SuccessorProof {
  const distinct = visibleDraftIdentity(text) !== predecessor.identity;
  let freshPaint: (() => number | undefined) | undefined;
  let unambiguous = false;
  const isStaged = () =>
    unambiguous &&
    freshPaint?.() !== undefined &&
    composer().matchesVisibleDraft?.(text, marker) === true;
  return {
    isStaged,
    observePaste: () => {
      unambiguous = distinct || predecessor.cleared();
      freshPaint = captureNativePaintGeneration(terminal);
    },
    deferCleanupOnFailure: (work) =>
      work().catch((error: unknown) => {
        requireComposerDraftPaint(terminal, {
          stillVisible: isStaged,
          cleared: () => freshPaint?.() !== undefined && isEmpty(),
        });
        throw error;
      }),
  };
}

export function guardUnconfirmedSuccessor(
  isEmpty: () => boolean,
  proof: Pick<SuccessorProof, "isStaged" | "observePaste">,
  existing: MessageWriteGuard | undefined,
): MessageWriteGuard {
  let heldSince: number | undefined;
  return (phase) => {
    if (!(isEmpty() || (phase !== "paste" && proof.isStaged()))) {
      if (phase === "recovery") return false;
      const now = performance.now();
      heldSince ??= now;
      if (now - heldSince < composerClearanceTimeoutMs) return false;
      const message =
        phase === "paste"
          ? previousDraftDidNotClear + draftClearanceHelp
          : "Elwood could not verify the pasted message before Enter. Check the composer before retrying.";
      throw elwoodError("wait_timeout", message);
    }
    if (existing?.(phase) === false) return false;
    if (phase === "paste") proof.observePaste();
    return true;
  };
}

const queuedDraftRecoveryDelayMs = 5_000;

export function waitForQueuedDraftRelease(
  terminal: ElwoodTerminal,
  draft: { cleared: () => boolean; paintedAfterSubmit: () => number | undefined },
  signal: AbortSignal,
  prepared: PreparedPaste | undefined,
): Promise<void> {
  const retry = prepared?.attemptQueuedRecovery;
  return waitForDraftRelease(
    terminal,
    draft.cleared,
    signal,
    retry && {
      attemptRecovery: (waiting) => retry(waiting, () => draft.paintedAfterSubmit() !== undefined),
      recoveryDelayMs: queuedDraftRecoveryDelayMs,
      waitForWakeup: () => prepared.queuedDraftOwnerEnded,
    },
  );
}

/** The caller's deadline does not discard the only proof of a submitted Tab draft. */
export function retainQueuedDraft(
  terminal: ElwoodTerminal,
  draft: { cleared: () => boolean; paintedAfterSubmit: () => number | undefined },
  closing: AbortSignal,
  prepared: PreparedPaste,
): boolean {
  const queue = prepared.queue!;
  queue.retainedAfterTimeout = true;
  const { recovery, callerInput } = queue;
  const attempt = prepared.attemptRetainedQueueEnter;
  if (!(recovery && callerInput && attempt)) return false;
  const signal = AbortSignal.any([closing, callerInput]);
  const held = () => !(signal.aborted || recovery.retainedRevoked() || draft.cleared());
  const frames = new RenderWakeup((wake) => {
    recovery.retain(wake);
    return subscribeRender(terminal, wake);
  });
  const watch = async () => {
    try {
      while (held()) {
        frames.consume();
        if (recovery.retainedKey())
          await attempt(signal, () => held() && draft.paintedAfterSubmit() !== undefined);
        if (held()) await frames.wait(signal);
      }
    } finally {
      frames.dispose();
      prepared.finishQueuedDraft?.();
    }
  };
  void watch().catch(() => undefined);
  return true;
}

export async function waitForDraftRelease(
  terminal: ElwoodTerminal,
  canProceed: () => boolean,
  signal: AbortSignal,
  {
    waitForWakeup,
    attemptRecovery,
    recoveryDelayMs,
    includeDraftClearanceHelp,
  }: {
    readonly waitForWakeup?: (signal: AbortSignal) => Promise<void> | undefined;
    readonly attemptRecovery?: ((signal: AbortSignal) => Promise<void>) | undefined;
    readonly recoveryDelayMs?: number;
    readonly includeDraftClearanceHelp?: () => boolean;
  } = {},
): Promise<void> {
  const deadline = new AbortController();
  const bounded = AbortSignal.any([signal, deadline.signal]);
  const recoverAt = recoveryDelayMs === undefined ? 0 : performance.now() + recoveryDelayMs;
  const timer = setTimeout(() => {
    const help = includeDraftClearanceHelp?.() ? draftClearanceHelp : "";
    deadline.abort(elwoodError("wait_timeout", previousDraftDidNotClear + help));
  }, composerClearanceTimeoutMs);
  timer.unref?.();
  const frame = new RenderWakeup((listener) => {
    // Native paint, confirmation settlement and an owning turn end can wake the writer.
    void waitForWakeup?.(bounded)?.then(listener, listener);
    return subscribeRender(terminal, listener);
  });
  try {
    for (;;) {
      frame.consume();
      throwIfInputAborted(bounded);
      if (canProceed()) return;
      const delay = Math.max(0, recoverAt - performance.now());
      if (attemptRecovery && delay === 0) {
        await attemptRecovery(bounded);
        throwIfInputAborted(bounded);
      }
      await frame.wait(bounded, delay || undefined);
    }
  } finally {
    clearTimeout(timer);
    deadline.abort();
    frame.dispose();
  }
}

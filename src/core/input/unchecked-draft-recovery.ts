/** Recover an owned unchecked Codex draft without repasting it (C-API-73). */
import { runContained } from "../contained.ts";
import type { ControlSubmitMode } from "../control-queue/traits.ts";
import { captureWriteBlock, type InputTerminal, resizeWriteGuard, writeUnsafe } from "./abort.ts";
import type { PasteGuard, PreparedPaste, RecoveryCheck } from "./paste-guard.ts";

export function prepareDraftRetries(
  terminal: InputTerminal,
  guard: PasteGuard | undefined,
  mode: ControlSubmitMode,
  prepared: PreparedPaste,
  draft: string,
  emptyFrame: object | undefined,
  recovery: RecoveryCheck | undefined,
) {
  const idle = prepareUncheckedDraftRecovery(terminal, guard, mode, draft, emptyFrame, recovery);
  const verifiedIdle =
    (mode === "pasted_input" || mode === "forced_prompt") && emptyFrame
      ? guard?.prepareIdleDraftProof?.(draft)
      : undefined;
  const idleRecovery = verifiedIdle ? guard?.captureRecovery?.("unchecked_prompt") : recovery;
  return (owner: AbortSignal | undefined, recordMarker: boolean) => {
    prepared.attemptRecoveryEnter = idle?.bind(owner);
    if (idle && recordMarker) prepared.recoveryDraftMarker = idle.marker;
    const queue = prepared.queue;
    if (owner) {
      const blocked = guard?.blocked;
      prepared.retryRetainedEnter = prepareOwnedDraftRetry(
        terminal,
        blocked ? { blocked } : undefined,
        owner,
        () => {
          if (prepared.queuedDraft) return queue?.recovery?.retainedKey();
          if (verifiedIdle?.matches() || idle?.matches()) return "\r";
          return undefined;
        },
        () =>
          prepared.retainedPrompt?.accepted.aborted !== false ||
          (prepared.queuedDraft
            ? queue?.recovery?.retainedRevoked() !== false
            : idleRecovery?.revoked() !== false),
        undefined,
        false,
      );
    }
    if (mode === "unchecked_prompt" && queue && owner) {
      let warned = false;
      const report = () => {
        if (warned) return;
        warned = true;
        if (guard?.onRecoveryFailure) runContained(guard.onRecoveryFailure);
      };
      const queueGuard = { ...guard, onRecoveryFailure: report };
      const recordEnter = (key: "\r" | "\t") => {
        if (key === "\r") queue.recoveryEnterAttempted = true;
      };
      prepared.queuedRetry = {
        reportFailure: report,
        attempt: withoutRetryResult(
          prepareOwnedDraftRetry(
            terminal,
            queueGuard,
            owner,
            () => queue.recovery?.key(),
            () => queue.recovery?.revoked() !== false,
            recordEnter,
          ),
        ),
        attemptRetained: withoutRetryResult(
          prepareOwnedDraftRetry(
            terminal,
            queueGuard,
            owner,
            () => queue.recovery?.retainedKey(),
            () =>
              queue.recoveryEnterAttempted === true || queue.recovery?.retainedRevoked() !== false,
            recordEnter,
          ),
        ),
      };
    }
  };
}

export function prepareUncheckedDraftRecovery(
  terminal: InputTerminal,
  guard: Pick<PasteGuard, "prepareIdleDraftProof" | "blocked" | "onRecoveryFailure"> | undefined,
  mode: ControlSubmitMode,
  draft: string,
  emptyFrame: object | undefined,
  recovery: RecoveryCheck | undefined,
) {
  if (mode !== "unchecked_prompt" || !emptyFrame || !guard || !recovery) return undefined;
  const proof = guard?.prepareIdleDraftProof?.(draft);
  if (!(guard && proof)) return undefined;
  const bind = (owner: AbortSignal | undefined): PreparedPaste["attemptRecoveryEnter"] =>
    owner &&
    withoutRetryResult(
      prepareOwnedDraftRetry(
        terminal,
        guard,
        owner,
        () => (proof.matches() ? "\r" : undefined),
        () => recovery.revoked(),
      ),
    );
  return { bind, marker: proof.marker, matches: proof.matches };
}

function withoutRetryResult(
  attempt: (signal: AbortSignal, authorized: () => boolean) => Promise<boolean>,
): NonNullable<PreparedPaste["attemptRecoveryEnter"]> {
  return async (signal, authorized) => {
    await attempt(signal, authorized);
  };
}

/** Recheck the native draft and write boundary without repasting or creating a new send. */
function prepareOwnedDraftRetry(
  terminal: InputTerminal,
  guard: Pick<PasteGuard, "blocked" | "onRecoveryFailure"> | undefined,
  owner: AbortSignal,
  selectKey: () => "\r" | "\t" | undefined,
  revoked: () => boolean,
  onWriteAttempt?: (key: "\r" | "\t") => void,
  single = true,
) {
  const reportFailure = guard?.onRecoveryFailure;
  let attempted = false;
  return async (signal: AbortSignal, authorized: () => boolean, writing?: () => void) => {
    if ((single && attempted) || owner.aborted || revoked() || !authorized()) return false;
    if (!(single || selectKey())) return false;
    const active = AbortSignal.any([owner, signal]);
    const sameResize = resizeWriteGuard(terminal);
    if ((await writeUnsafe(terminal, guard, active)) || !sameResize()) return false;
    const blocked = captureWriteBlock(terminal, guard?.blocked);
    const key = selectKey();
    if (
      !key ||
      blocked() ||
      active.aborted ||
      revoked() ||
      !authorized() ||
      terminal.xterm?.options.disableStdin === true
    )
      return false;
    attempted = true;
    writing?.();
    onWriteAttempt?.(key);
    try {
      await terminal.sendInput(key);
    } catch {
      // Keep waiting for native clearance and preserve the original receipt.
      if (reportFailure) runContained(reportFailure);
    }
    return true;
  };
}

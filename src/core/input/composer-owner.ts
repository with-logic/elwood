/** The queued writer's narrow boundary with session-owned composer cleanup (C-API-56). */
import { clearStagedComposer, type InputTerminal, resizeWriteGuard, writeUnsafe } from "./abort.ts";
import type { ComposerCleanup } from "./composer-cleanup.ts";

export type ComposerDraft = {
  rawInputSignal: AbortSignal;
  pending: boolean;
  consumed?: ConsumedProof;
  /** Native clearance of a draft whose ownership cannot authorize a clear. */
  emptyAfterHold?: () => boolean;
};

export const composerOwners = new WeakMap<InputTerminal, ComposerCleanup>();
/** The awaited writer's acceptance check, read when cleanup runs: fresh empty input after Enter. */
export type ConsumedProof = () => boolean;

/** Register ComposerCleanup before staging `text`; unregistered terminals record no ownership. */
export function stageComposer(terminal: InputTerminal, text = ""): AbortSignal | undefined {
  return composerOwners.get(terminal)?.stage(text);
}
/** Mark submission after staging; this is also a no-op without prior registration. */
export function submittedComposer(terminal: InputTerminal): void {
  composerOwners.get(terminal)?.submitted();
}
/**
 * Mark awaited input's physical Enter; its draft stays owned until consumption is verified.
 * `consumed` lets later cleanup release that draft without clear keys once it holds.
 */
export function enteredComposer(terminal: InputTerminal, consumed?: ConsumedProof): void {
  composerOwners.get(terminal)?.entered(consumed);
}

export function ownsStagedAttachment(terminal: InputTerminal): boolean {
  return composerOwners.get(terminal)?.ownsStagedAttachment === true;
}

export function retainUnverifiedDraft(terminal: InputTerminal, cleared: () => boolean): void {
  composerOwners.get(terminal)?.retainUnverifiedDraft(cleared);
}

/** Session cleanup waits for finalizers. Direct callers can only attempt a best-effort clear. */
export async function requestComposerCleanup(
  terminal: InputTerminal,
  blocked?: () => boolean,
): Promise<void> {
  const owner = composerOwners.get(terminal);
  if (owner) return owner.defer();
  const sameResize = resizeWriteGuard(terminal);
  if (!(await writeUnsafe(terminal, { blocked: () => blocked?.() === true })) && sameResize())
    await clearStagedComposer(terminal);
}

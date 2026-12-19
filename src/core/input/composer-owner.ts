/** The queued writer's narrow boundary with session-owned composer cleanup (C-API-56). */
import { clearStagedComposer, type InputTerminal, resizeWriteGuard, writeUnsafe } from "./abort.ts";
import type { ComposerCleanup } from "./composer-cleanup.ts";
import type { ExplicitDraftPaint, NativePromptQueue } from "./paste-guard.ts";

export const composerOwners = new WeakMap<InputTerminal, ComposerCleanup>();
/** The awaited writer's acceptance check, read when cleanup runs: fresh empty input after Enter. */
export type ConsumedProof = () => boolean;

/** Register ComposerCleanup before staging `text`; unregistered terminals record no ownership. */
export function stageComposer(
  terminal: InputTerminal,
  text = "",
  queue?: NativePromptQueue,
): AbortSignal | undefined {
  return composerOwners.get(terminal)?.stage(text, queue);
}
/** Mark submission after staging; this is also a no-op without prior registration. */
export function submittedComposer(terminal: InputTerminal): void {
  composerOwners.get(terminal)?.submitted();
}

/** Keep a cancelled fallback paste reserved until fresh output permits safe cleanup. */
export function requireComposerDraftPaint(
  terminal: InputTerminal,
  paint: ExplicitDraftPaint,
): void {
  composerOwners.get(terminal)?.requireDraftPaint(paint);
}

export function waitsForComposerDraftPaint(terminal: InputTerminal): boolean {
  return composerOwners.get(terminal)?.waitsForDraftPaint === true;
}
/**
 * Mark awaited input's physical Enter; its draft stays owned until consumption is verified.
 * `consumed` lets later cleanup release that draft without clear keys once it holds.
 */
export function enteredComposer(terminal: InputTerminal, consumed?: ConsumedProof): void {
  composerOwners.get(terminal)?.entered(consumed);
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

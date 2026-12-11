/** Transfer a staged ordinary message's physical slot to an owning Stop prompt (C-HOOK-11). */
import type { MessageWriteGuard, QueuedOperation } from "./types.ts";

export const parkStagedMessage = new Error("Yield the staged message to the owning Stop prompt.");

function isOwningStopPrompt(operation: QueuedOperation): boolean {
  return (
    operation.kind === "prompt" && !operation.attach && operation.beforeEnter?.ownsStop?.() === true
  );
}

export function guardMessageWrite(
  operation: QueuedOperation,
  waiting: readonly QueuedOperation[],
  capture?: () => MessageWriteGuard,
): MessageWriteGuard | undefined {
  if (operation.kind !== "message") return undefined;
  const guard = capture?.();
  if (
    !guard ||
    operation.attach ||
    operation.origin.kind !== "caller" ||
    operation.origin.awaitInputConsumption
  )
    return guard;
  return (phase, canPark) => {
    const allowed = guard(phase);
    if (!allowed && phase === "enter" && waiting.some(isOwningStopPrompt) && canPark?.())
      throw parkStagedMessage;
    return allowed;
  };
}

/** Keep the live Stop prompt first among bypassable operations. */
export function promoteStopPrompt(waiting: QueuedOperation[]): boolean {
  const index = waiting.findIndex(isOwningStopPrompt);
  if (index < 0) return false;
  waiting.unshift(waiting.splice(index, 1)[0]!);
  return true;
}

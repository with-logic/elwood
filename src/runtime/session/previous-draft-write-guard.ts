/** Verify both physical writes when an unconfirmed Enter releases the next text send (C-API-73). */
import { controlOperationTraits } from "../../core/control-queue/traits.ts";
import type { MessageWriteGuard, QueuedOperation } from "../../core/control-queue/types.ts";
import { elwoodError } from "../../core/errors.ts";

export const composerClearanceTimeoutMs = 15_000;

export function needsFreshComposer({ kind, attach, origin }: QueuedOperation): boolean {
  return (
    kind === "forced_prompt" ||
    controlOperationTraits[kind].submitMode === "command" ||
    attach !== undefined ||
    (origin.kind === "caller" && origin.awaitInputConsumption === true)
  );
}

export function guardUnconfirmedSuccessor(
  isEmpty: () => boolean,
  successorIsStaged: () => boolean,
  existing: MessageWriteGuard | undefined,
): MessageWriteGuard {
  let heldSince: number | undefined;
  return (phase) => {
    if (!(isEmpty() || (phase !== "paste" && successorIsStaged()))) {
      if (phase === "recovery") return false;
      const now = performance.now();
      heldSince ??= now;
      if (now - heldSince < composerClearanceTimeoutMs) return false;
      throw elwoodError("wait_timeout", "The previous message draft did not clear.");
    }
    return existing?.(phase) !== false;
  };
}

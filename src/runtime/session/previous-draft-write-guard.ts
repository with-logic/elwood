/** Recheck a retained draft at the successor's physical paste boundary (C-API-73). */
import type { MessageWriteGuard } from "../../core/control-queue/types.ts";
import { elwoodError } from "../../core/errors.ts";

export const composerClearanceTimeoutMs = 15_000;

export function guardFollowingPaste(
  retained: (checkOtherDrafts: boolean) => boolean,
  existing: MessageWriteGuard | undefined,
): MessageWriteGuard {
  let heldSince: number | undefined;
  return (phase) => {
    // A successor can already have placed its own image chips. At this point
    // match the preceding text or continue a hold that already had proof.
    if (phase === "paste" && retained(false)) {
      const now = performance.now();
      heldSince ??= now;
      if (now - heldSince < composerClearanceTimeoutMs) return false;
      throw elwoodError("wait_timeout", "The previous message draft did not clear.");
    }
    return existing?.(phase) !== false;
  };
}

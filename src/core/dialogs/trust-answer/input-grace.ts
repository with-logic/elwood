/** Waits for a native workspace trust prompt to accept keys (PRD §5.3, C-ATTN-07). */
import { deadlineClock, scheduleDeadline } from "../../timers.ts";

export function scheduleInputGrace(
  earliestInputAtMs: number | undefined,
  now: number,
  advance: () => void,
): (() => void) | undefined {
  if (earliestInputAtMs === undefined || earliestInputAtMs <= now) return undefined;
  return scheduleDeadline(
    { deadlineAtMs: earliestInputAtMs, initialDelayMs: Math.ceil(earliestInputAtMs - now) },
    advance,
    deadlineClock,
  );
}

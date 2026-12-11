/** Advance the fake clock until a PTY write, frame or loop event arrives (PRD §5.3, §5.9). */
import { vi } from "vitest";

export async function advanceUntil(
  ready: () => boolean,
  {
    stepMs = 25,
    timeoutMs = 1_000,
  }: { readonly stepMs?: number; readonly timeoutMs?: number } = {},
): Promise<void> {
  if (!(stepMs > 0)) throw new RangeError("The fake clock step must be positive");
  for (let elapsed = 0; elapsed < timeoutMs; elapsed += stepMs) {
    if (ready()) return;
    await vi.advanceTimersByTimeAsync(Math.min(stepMs, timeoutMs - elapsed));
  }
  if (!ready()) throw new Error(`Condition did not hold after ${timeoutMs} ms of virtual time`);
}

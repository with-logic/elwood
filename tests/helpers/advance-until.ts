/** Advance the fake clock until a PTY write, frame or loop event arrives (PRD §5.3, §5.9). */
import { vi } from "vitest";

export async function advanceUntil(ready: () => boolean, timeoutMs = 1_000): Promise<void> {
  for (let elapsed = 0; elapsed < timeoutMs; elapsed += 25) {
    if (ready()) return;
    await vi.advanceTimersByTimeAsync(Math.min(25, timeoutMs - elapsed));
  }
  if (!ready()) throw new Error(`Condition did not hold after ${timeoutMs} ms of virtual time`);
}

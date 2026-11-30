/** Advance fake time for an already-started operation that waits on timer-driven completion. */
import { vi } from "vitest";

export async function settleFakeTimers<T>(operation: Promise<T>): Promise<T> {
  const [result] = await Promise.all([operation, vi.runAllTimersAsync()]);
  return result;
}

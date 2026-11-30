/** Advance an operation through timer-driven facade completion (PRD §5.8). */
import { vi } from "vitest";

export async function settleFakeTimers<T>(operation: Promise<T>): Promise<T> {
  const [result] = await Promise.all([operation, vi.runAllTimersAsync()]);
  return result;
}

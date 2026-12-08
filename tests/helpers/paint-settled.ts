/**
 * Paints a whole screen on a fake PTY under fake timers and waits until the session's terminal
 * has rendered it, so the frame's readiness checks run before a test advances time (C-API-56).
 */
import { vi } from "vitest";
import type { FakePty } from "./fake-pty.ts";

export async function paintSettled(
  pty: FakePty,
  session: { readonly terminal: { settled(): Promise<void> } },
  bytes: string,
): Promise<void> {
  pty.emitData(`\u001b[2J\u001b[H${bytes}`);
  const settled = session.terminal.settled();
  await vi.advanceTimersByTimeAsync(0);
  await settled;
}

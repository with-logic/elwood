/** Closing a session between render notification and classification revokes its target watch. */
import { expect, test, vi } from "vitest";
import { bindLiveInputTarget } from "../../src/runtime/session/live-input-target.ts";
import { subscribeRender } from "../../src/terminal/cursor.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";

test("C-API-76 a render notification queued before close cannot classify input afterward", async () => {
  const terminal = createHeadlessTerminal({ cols: 80, rows: 20 }, () => {});
  const closing = new AbortController();
  const blocked = vi.fn(() => false);
  const target = bindLiveInputTarget({
    terminal,
    closing: closing.signal,
    composer: () => ({
      emptyFrame: () => undefined,
      stagedFrame: () => false,
      imageChipCount: () => undefined,
      prepareStaged: () => () => false,
    }),
    isInputBlocked: blocked,
    hasOwnedHold: () => false,
    hasReachedReadiness: () => true,
    warn: vi.fn(),
  });
  const pending = Promise.withResolvers<void>();
  const watching = target.watch(undefined, () => pending.promise);
  const off = subscribeRender(terminal, () => closing.abort());
  try {
    expect(blocked).toHaveBeenCalledOnce();
    await terminal.writeOutput("Render notification");
    expect(closing.signal.aborted).toBe(true);
    expect(blocked).toHaveBeenCalledOnce();
  } finally {
    off();
    pending.resolve();
    await watching;
    terminal.dispose();
  }
});

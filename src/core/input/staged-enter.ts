/** Run first Enter through the ordinary write barrier and any held-paste proof (C-API-56). */
import type { MessageWriteGuard } from "../control-queue/types.ts";
import { type InputTerminal, waitForInput, writeWhenSafe } from "./abort.ts";
import type { HeldPaste, PasteGuard } from "./paste-guard.ts";

export async function writeStagedEnter(
  terminal: InputTerminal,
  guard: PasteGuard | undefined,
  signals: { readonly rawAware: AbortSignal | undefined; readonly queue: AbortSignal | undefined },
  held: HeldPaste | undefined,
  messageGuard: MessageWriteGuard | undefined,
  settleDelayMs: number,
  write: () => void | Promise<void>,
): Promise<void> {
  const allowed = messageGuard && (() => messageGuard("enter"));
  if (!held) {
    await waitForInput(settleDelayMs, signals.queue);
    return writeWhenSafe(terminal, guard, signals.rawAware, write, allowed);
  }
  const signal = signals.queue ? AbortSignal.any([held.signal, signals.queue]) : held.signal;
  await waitForInput(settleDelayMs, signal);
  return writeWhenSafe(
    terminal,
    {
      blocked: () => {
        const blocked = guard?.blocked?.() === true;
        if (blocked) held.hold();
        return blocked;
      },
    },
    signal,
    write,
    () => {
      if (allowed?.() === false) {
        held.hold();
        return false;
      }
      return held.verify();
    },
  );
}

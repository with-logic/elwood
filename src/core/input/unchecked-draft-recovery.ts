/** Recover one provably owned idle Codex draft while a successor waits (C-API-73). */
import type { ControlSubmitMode } from "../control-queue/traits.ts";
import { captureWriteBlock, type InputTerminal, resizeWriteGuard, writeUnsafe } from "./abort.ts";
import type { PasteGuard, PreparedPaste, RecoveryCheck } from "./paste-guard.ts";

export function prepareUncheckedDraftRecovery(
  terminal: InputTerminal,
  guard: PasteGuard | undefined,
  mode: ControlSubmitMode,
  draft: string,
  emptyFrame: object | undefined,
  recovery: RecoveryCheck | undefined,
) {
  if (mode !== "unchecked_prompt" || !emptyFrame) return undefined;
  const matchesDraft = guard?.prepareUncheckedDraft?.(draft);
  if (!matchesDraft) return undefined;
  return (owner: AbortSignal | undefined): PreparedPaste["retryUnconfirmed"] => {
    if (!owner) return undefined;
    let attempted = false;
    const revoked = () => owner.aborted || recovery?.revoked() === true;
    return async (signal, authorized) => {
      if (attempted || revoked() || !authorized()) return;
      const active = AbortSignal.any([owner, signal]);
      const sameResize = resizeWriteGuard(terminal);
      if ((await writeUnsafe(terminal, guard, active)) || !sameResize()) return;
      const blocked = captureWriteBlock(terminal, guard?.blocked);
      if (
        !matchesDraft() ||
        blocked() ||
        active.aborted ||
        revoked() ||
        !authorized() ||
        terminal.xterm?.options.disableStdin === true
      )
        return;
      attempted = true;
      try {
        await terminal.sendInput("\r");
      } catch {
        // Keep waiting for native clearance and keep the original receipt unconfirmed.
      }
    };
  };
}

/** Bind native input confirmation to a queued paste and its recovery (PRD §5.3). */
import type { PasteConfirmation, PasteDispatch, PasteGuard } from "../../core/input/paste-guard.ts";

const forwardWrite: PasteDispatch = (_data, dispatch) => dispatch();

/** Resolve the adapter lazily because it initializes after the base session constructor. */
export function watchSessionPastes(
  guard: PasteGuard,
  confirmation: () => PasteConfirmation | undefined,
): PasteGuard {
  const capture = guard.captureRecovery;
  return {
    ...guard,
    ...(capture && {
      captureRecovery: (guidance, unchecked) => {
        const recoveryCheck = capture(guidance, unchecked);
        return confirmation()?.captureRecovery(recoveryCheck, guidance, unchecked) ?? recoveryCheck;
      },
    }),
    observePaste: (payload, empty, purpose, prepared) => {
      const guidance = purpose === true;
      const observe = guard.observePaste?.(payload, empty, guidance, prepared);
      return (
        confirmation()?.observePaste(observe ?? forwardWrite, payload, guidance, prepared) ??
        observe
      );
    },
  };
}

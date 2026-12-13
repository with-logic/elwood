/** Bound one unchecked prompt's startup wait without changing session readiness (C-API-80). */
import { waitForInput } from "../../core/input/abort.ts";
import { unsafeWriteRetryMs } from "../../core/input/constants.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { launchHandoffAt } from "../../terminal/launch/handoff.ts";
import type { InitialReadinessHold } from "../readiness/gate.ts";
import type { AttachTask } from "./image-attach.ts";
import type { SessionLifecycle } from "./lifecycle.ts";

/** Queue and budget immediately; perform the wait before staging images or text in this slot. */
export function withStartupWait(
  session: { readonly everReady: boolean; readonly terminal: ElwoodTerminal },
  waitMs: number | undefined,
): (attach?: AttachTask) => AttachTask | undefined {
  if (session.everReady || waitMs === undefined) return (attach) => attach;
  const queuedAt = performance.now();
  return (attach) => async (signal) => {
    while (!session.everReady) {
      const handedOff = launchHandoffAt(session.terminal.xterm);
      if (handedOff !== undefined && performance.now() - Math.max(queuedAt, handedOff) >= waitMs)
        break;
      await waitForInput(unsafeWriteRetryMs, signal);
    }
    signal.throwIfAborted();
    await attach?.(signal);
  };
}

/** Retain modal, question and shutdown arbitration while bypassing the startup screen check. */
export function blocksSessionInput(
  session: Pick<
    SessionLifecycle,
    | "everReady"
    | "permissionAttention"
    | "inputBlocking"
    | "unrecognizedStartupOnly"
    | "automationInputBlocking"
    | "closing"
    | "status"
  >,
  hold: InitialReadinessHold | undefined,
  uncheckedStartup: boolean | undefined,
): boolean {
  const bypassStartupRecognition = uncheckedStartup === true && !session.everReady;
  const screenHeld = session.inputBlocking || session.status === "blocked";
  return (
    session.closing.signal.aborted ||
    session.automationInputBlocking ||
    session.permissionAttention?.holdsInput === true ||
    (screenHeld && !(bypassStartupRecognition && session.unrecognizedStartupOnly)) ||
    (!bypassStartupRecognition && hold?.holdsWrites(session.everReady) === true)
  );
}

/** Preserve an earlier native dialog's latch across unfamiliar startup frames. */
export function onlyUnrecognizedStartup(
  active: Pick<
    SessionLifecycle,
    "inputBlocking" | "unrecognizedStartupOnly" | "automationInputBlocking"
  >,
  { unknown, nativeDialog }: { readonly unknown: boolean; readonly nativeDialog: boolean },
): boolean {
  return (
    unknown &&
    !nativeDialog &&
    !active.automationInputBlocking &&
    (!active.inputBlocking || active.unrecognizedStartupOnly === true)
  );
}

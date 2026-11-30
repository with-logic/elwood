/**
 * A render-settlement barrier for NON-TRUST automated startup writes.
 * Implements PRD §5.1/§5.4 and C-API-56: rendering is asynchronous (§4.1), so a trust
 * gate can be RECEIVED while the last observed frame is still the previous screen.
 * The veto is `trustGateVisible`, which covers allowlisted candidates AND off-allowlist
 * gates in the native grammar — a reworded gate classifies as `unknown` to `trustView`,
 * so vetoing on candidates alone would let an automated key reach a human-owned gate.
 * Startup automation decides from that observed frame, so without a barrier the Codex
 * update skip or the Claude browser-tools decline can write into a gate that has
 * arrived but not been classified. Each write therefore observes everything received,
 * fails closed when it cannot, and only then re-checks the settled frame.
 *
 * Scope is deliberate: this guards the NON-TRUST writer, never the trust writer.
 * Answering a trust gate is `TrustPromptResponder`'s own job, so vetoing it here would
 * block the one writer that is supposed to act on such a frame.
 *
 * Withholding is REPORTED, not silent. The settled frame is the first trustworthy view
 * of the screen, so a caller that decided from the pre-settle frame must be able to
 * learn its key never went out — otherwise it latches the prompt as handled and emits
 * success telemetry for a key nobody sent.
 */

import type { ElwoodAgentKind } from "../activity/index.ts";
import { type InputTerminal, resizeWriteGuard, writeUnsafe } from "../input/abort.ts";
import { trustGateVisible } from "../trust/blocking.ts";

/** What a non-trust automation write returns; void writers settle immediately. */
export type NonTrustAutomationWriter = (input: string) => void | Promise<void>;

/** `withheld`: nothing reached the PTY. A live prompt may be retried on a later
 * frame; lifecycle cancellation is permanent and callers must not retry it. */
export type AutomationWriteResult = "written" | "withheld";

/**
 * Wrap the NON-TRUST automation writer: observe all received output, then withhold the
 * key if the settled frame shows a trust gate or the caller's own `stillValid` check no
 * longer holds. `stillValid` runs AFTER settlement, so a caller whose key encodes screen
 * state (an option number, a latched prompt) can revalidate it against the frame that is
 * actually on screen rather than the one it decided from.
 */
export function guardedNonTrustAutomationWrite(
  terminal: InputTerminal,
  write: NonTrustAutomationWriter,
  readFrame: () => string,
  agent: ElwoodAgentKind,
  stillValid: (frameText: string, input: string) => boolean = () => true,
  cancelled: () => boolean = () => false,
  signal?: AbortSignal,
): (input: string, perWrite?: (frameText: string) => boolean) => Promise<AutomationWriteResult> {
  return async (input, perWrite) => {
    // The settle await below SUSPENDS this write, so the session can close while it is
    // parked. Check before and after: the physical `sendInput` must never run for a
    // session that is already closing, or an Escape lands on a dead/reused PTY
    // (C-CLAUDE-22).
    if (cancelled()) return "withheld";
    // `writeUnsafe` awaits `terminal.settled()`, so the frame read next reflects every
    // byte received before this write was requested. It fails closed when observation
    // exceeds its budget or a render has failed (C-API-56).
    let sameResize: () => boolean;
    do {
      sameResize = resizeWriteGuard(terminal);
      if (await writeUnsafe(terminal, undefined, signal)) return "withheld";
    } while (!sameResize());
    if (cancelled()) return "withheld";
    const frame = readFrame();
    if (trustGateVisible(frame, agent)) return "withheld";
    if (!stillValid(frame, input)) return "withheld";
    // A caller may also pass a predicate CAPTURED for this single write, so a later
    // attempt mutating shared state cannot validate an older key (#42 round 3).
    if (perWrite !== undefined && !perWrite(frame)) return "withheld";
    if (!sameResize()) return "withheld";
    await write(input);
    return "written";
  };
}

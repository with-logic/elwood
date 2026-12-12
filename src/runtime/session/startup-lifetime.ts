/**
 * A session's startup automation and its lifetime: raw caller input hands the startup prompt on
 * screen to the caller; it and every `answerDialog()` call re-arm the backstop's release; raw
 * caller input and a host's accepted trust answer count as answering a trust prompt, and a
 * declined one does not; closing cancels automation before the PTY goes (PRD §5.3, §5.4, C-TRUST-01,
 * C-API-76).
 */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import type { InputTargetTimeoutPolicy } from "../../core/input/input-target-policy.ts";
import type { AutomationHolds } from "../../core/trust/answered.ts";
import type { ReadinessGate } from "../readiness/gate.ts";
import type { SessionLifecycle } from "./lifecycle.ts";
import { onCallerInput, onHostAnswerDialogCall, onHostTrustAcceptance } from "./session-input.ts";

/** The startup prompt responder: trust automation and Codex's update-skip repaint (C-CODEX-27). */
export type StartupAutomationState<A extends ElwoodAgentKind = ElwoodAgentKind> =
  AutomationHolds<A> & {
    /** Its holds from the backstop, where an answered trust prompt not drawn since holds nothing. */
    readonly fromBackstop: AutomationHolds<A>;
    dispose(): void;
    observeClearance?(frame: string): void;
  };

/**
 * Cancel automation synchronously before signaling or disposing its PTY, and hand the startup
 * prompt on screen to the caller as soon as raw caller input reaches the session's terminal.
 */
export function bindStartupLifetime<A extends ElwoodAgentKind>(
  session: Pick<SessionLifecycle, "closing" | "bindInitialReadinessHold" | "terminal">,
  trust: StartupAutomationState<A> & { callerInput(): void; hostAcceptedTrust(): void },
  readiness: ReadinessGate,
  inputTargetTimeout?: InputTargetTimeoutPolicy,
): void {
  // Bound synchronously after the terminal attaches, before PTY output can arrive.
  readiness.bindTerminal(session.terminal);
  session.bindInitialReadinessHold({ ...readiness, inputTargetTimeout });
  const stopCallerInput = onCallerInput(session.terminal, () => {
    trust.callerInput();
    readiness.callerInput();
  });
  onHostAnswerDialogCall(session.terminal, () => readiness.callerInput());
  onHostTrustAcceptance(session.terminal, () => trust.hostAcceptedTrust());
  session.closing.signal.addEventListener(
    "abort",
    () => {
      stopCallerInput();
      trust.dispose();
      readiness.ready.cancel();
    },
    { once: true },
  );
}

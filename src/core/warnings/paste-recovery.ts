/** Content-free warning for a detached paste recovery failure (PRD §5.7). */
import type { ElwoodAgentKind } from "../activity/index.ts";

export function pasteRecoveryFailedWarning(elwoodSessionId: string, agent: ElwoodAgentKind) {
  return {
    elwoodSessionId,
    agent,
    source: "lifecycle",
    code: "paste_recovery_failed",
    severity: "warning",
    message: "An Elwood attempt to recover the staged paste failed.",
    raw: "paste_recovery_failed",
  } as const;
}

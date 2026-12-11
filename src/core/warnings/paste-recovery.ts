/** Content-free warning for a detached paste recovery failure (PRD §5.7). */
import type { ElwoodAgentKind } from "../activity/index.ts";

export function pasteRecoveryFailedWarning(elwoodSessionId: string, agent: ElwoodAgentKind) {
  return {
    elwoodSessionId,
    agent,
    source: "lifecycle",
    code: "paste_recovery_failed",
    severity: "warning",
    message: "Elwood stopped attempting to recover the staged paste after an unexpected error.",
    raw: "paste_recovery_failed",
  } as const;
}

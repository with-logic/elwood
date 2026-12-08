/**
 * Claude's initial-readiness gate: its deadline needs a verified idle composer; its version
 * banner drawn alone while it loads is a startup screen, not an unrecognized one, and takes no
 * held input; and its startup refusal list keeps the backstop's release off its first-launch,
 * trust, MCP server and API key screens (PRD §5.3, §5.4, C-API-28, C-ATTN-11, C-API-76).
 */
import { createNativeBootFrameMatcher } from "../../runtime/readiness/boot-frame.ts";
import { createStartupReadinessGate } from "../../runtime/session/startup-readiness.ts";
import { claudeRefusedStartupScreen } from "./startup-refusal.ts";

/** Claude's version banner drawn alone while it loads (C-ATTN-11). */
export const isClaudeBootFrame = createNativeBootFrameMatcher(/Claude Code v\d+\.\d+\.\d+/);

/** The gate tags its reports with Claude itself, and Claude supplies its own screens. */
type ClaudeStartupDiagnostics = Omit<
  Parameters<typeof createStartupReadinessGate>[2],
  | "nativeStartupScreen"
  | "refusedStartupScreen"
  | "ownStartupHold"
  | "preInputScreen"
  | "lateGateScreen"
  | "session"
> & { readonly elwoodSessionId: string };

export function createClaudeReadinessGate(
  onReady: () => void,
  resumed: boolean,
  diagnostics: ClaudeStartupDiagnostics,
) {
  const { elwoodSessionId, ...rest } = diagnostics;
  return createStartupReadinessGate(onReady, resumed, {
    ...rest,
    session: { agent: "claude", elwoodSessionId },
    nativeStartupScreen: isClaudeBootFrame,
    preInputScreen: isClaudeBootFrame,
    refusedStartupScreen: claudeRefusedStartupScreen,
    // Claude draws no wait of its own, and no screen a late startup gate replaces.
    ownStartupHold: () => false,
    lateGateScreen: () => false,
  });
}

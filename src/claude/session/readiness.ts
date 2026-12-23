/**
 * Claude's initial-readiness gate: its deadline needs a verified idle composer; its version
 * banner drawn alone while it loads is a startup screen, not an unrecognized one, and takes no
 * held input; and its startup denylist holds readiness on, and keeps the backstop's release off,
 * its first-launch, trust, MCP server and credential screens (PRD §5.3, §5.4, C-API-28,
 * C-API-76, C-ATTN-11, C-ATTN-14).
 */
import { createNativeBootFrameMatcher } from "../../runtime/readiness/boot-frame.ts";
import { createStartupReadinessGate } from "../../runtime/session/startup-readiness.ts";
import { settledLiveSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { isClaudeAutoModeOfferMenu } from "../auto-mode/offer.ts";
import { claudeFencedComposer } from "../composer/fenced.ts";
import { browserToolsPromptVisible } from "../startup-prompts.ts";
import { matchesClaudeCredentialScreen, matchesClaudeStartupDenylist } from "./startup-denylist.ts";

/** Claude's version banner drawn alone while it loads (C-ATTN-11). */
export const isClaudeBootFrame = createNativeBootFrameMatcher(/Claude Code v\d+\.\d+\.\d+/);

/** The gate tags its reports with Claude itself, and Claude supplies its own screens. */
type ClaudeStartupReadinessInputs = Omit<
  Parameters<typeof createStartupReadinessGate>[2],
  | "nativeStartupScreen"
  | "matchesStartupDenylist"
  | "matchesCurrentStartupDenylist"
  | "signInScreen"
  | "preInputScreen"
  | "automatedPrompt"
  | "inputLoopComposer"
  | "session"
> & { readonly elwoodSessionId: string };

export function createClaudeReadinessGate(
  onReady: () => void,
  resumed: boolean,
  readinessInputs: ClaudeStartupReadinessInputs,
) {
  const { elwoodSessionId, ...rest } = readinessInputs;
  let terminal: ElwoodTerminal;
  const gate = createStartupReadinessGate(onReady, resumed, {
    ...rest,
    session: { agent: "claude", elwoodSessionId },
    nativeStartupScreen: isClaudeBootFrame,
    matchesStartupDenylist: matchesClaudeStartupDenylist,
    // Backstop checks can supply text with a staged echo removed. Read wrap flags only
    // for the current untouched frame, so a stripped credential quote stays stripped.
    matchesCurrentStartupDenylist: (frame) =>
      settledLiveSnapshot(terminal)?.text === frame &&
      matchesClaudeCredentialScreen(frame, terminal),
    signInScreen: matchesClaudeCredentialScreen,
    // Claude draws no wait of its own, and no screen a late startup gate replaces.
    preInputScreen: isClaudeBootFrame,
    inputLoopComposer: claudeFencedComposer,
    automatedPrompt: (frame) =>
      browserToolsPromptVisible(frame) || isClaudeAutoModeOfferMenu(frame),
  });
  return {
    ...gate,
    bindTerminal(bound: ElwoodTerminal) {
      terminal = bound;
      gate.bindTerminal(bound);
    },
  };
}

/**
 * Claude turn acceptance for ergonomic collection (PRD §5.8, C-API-59, C-CLAUDE-25): the submit
 * hook echoes the pasted payload as Claude's composer left it, inside the standalone
 * `<pasted_content>` envelope of §5.4 when Claude wrapped it (C-API-67).
 */
import { createAcceptanceSignal } from "../core/simple/acceptance-signal.ts";
import type { TurnBoundaryHook } from "../core/simple/turn-types.ts";
import type { ClaudeHookEventFor } from "./hooks/index.ts";
import { unownedClaudeEndings } from "./hooks/stop-failure.ts";
import {
  normalizeClaudePastedPayload as comparable,
  digestClaudePastedPayload,
} from "./input-text.ts";
import { claudePasteEnvelopeId, claudeSubmitPresentation } from "./pasted-content.ts";

// The native session id the envelope id derives from must stay a field of the real submit hook.
type SessionField = Pick<ClaudeHookEventFor<"UserPromptSubmit">, "session_id">;
const sessionFieldCheck: SessionField extends { readonly session_id: string } ? true : never = true;
void sessionFieldCheck;

function nativeSessionId(hookEvent: TurnBoundaryHook): string {
  return "session_id" in hookEvent && typeof hookEvent.session_id === "string"
    ? hookEvent.session_id
    : "";
}

/**
 * Claude echoes a paste directly or inside its session's standalone envelope.
 */
function echoedText(nativePrompt: string, hookEvent: TurnBoundaryHook): string {
  const envelopeId = claudePasteEnvelopeId(nativeSessionId(hookEvent));
  // The hook handler already presented this event's `user_message`; reuse it.
  const { text: echoed } = claudeSubmitPresentation(hookEvent, nativePrompt, envelopeId);
  return echoed;
}

export function echoesClaudePaste(
  nativePrompt: string,
  payload: string,
  hookEvent: TurnBoundaryHook,
): boolean {
  return comparable(echoedText(nativePrompt, hookEvent)) === comparable(payload);
}

export const claudeAcceptanceSignal = createAcceptanceSignal(
  comparable,
  (prompt, hook) => comparable(echoedText(prompt, hook)),
  {
    pastedDigest: digestClaudePastedPayload,
    submittedDigest: (hook) => digestClaudePastedPayload(echoedText(hook.prompt, hook)),
  },
  (hook) => !unownedClaudeEndings.has(hook),
);

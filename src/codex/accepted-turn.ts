/**
 * Normalize authenticated Codex UPS and Stop identity for collection, and the paste echo its
 * `UserPromptSubmit` carries (PRD §5.3, §5.8, C-API-77).
 */
import {
  createAcceptanceSignal,
  registerAcceptanceSignal,
} from "../core/simple/acceptance-signal.ts";
import { registerNativeTurnReader } from "../core/simple/submission-context.ts";
import type { NativeTurnReader } from "../core/simple/turn-identity.ts";
import type { TurnBoundaryHook } from "../core/simple/turn-types.ts";
import type { CodexHookEventFor } from "./hooks/index.ts";
import { normalizeCodexPastedPayload } from "./input-text.ts";

type SubmitIdentity = { readonly prompt: string; readonly turn_id: string };
type SubmitFields = Pick<Required<CodexHookEventFor<"UserPromptSubmit">>, keyof SubmitIdentity>;
const submitIdentityCheck: SubmitFields extends SubmitIdentity ? true : never = true;
void submitIdentityCheck;

function turnId(event: TurnBoundaryHook): string | undefined {
  return "turn_id" in event && typeof event.turn_id === "string" && event.turn_id.length > 0
    ? event.turn_id
    : undefined;
}

export const codexTurnIdentity: NativeTurnReader = {
  prepareAcceptance: (payload) => {
    // Payload is already sanitized by the physical paste writer: normalize once per owner.
    const submitted = normalizeCodexPastedPayload(payload);
    return (event) =>
      event.hook_event_name === "UserPromptSubmit" && event.prompt === submitted
        ? turnId(event)
        : undefined;
  },
};

/** Codex's `UserPromptSubmit` echoes a paste trimmed and with LF line breaks. */
export const codexAcceptanceSignal = createAcceptanceSignal(
  (nativePrompt, payload) => nativePrompt === normalizeCodexPastedPayload(payload),
);

/** A live Codex session's turn identity and paste echo, keyed on the session. */
export function registerCodexTurnReaders(session: object): void {
  registerNativeTurnReader(session, codexTurnIdentity);
  registerAcceptanceSignal(session, codexAcceptanceSignal);
}

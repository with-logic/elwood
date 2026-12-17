/**
 * Read Codex turn identity and compare native submit hooks with the pasted prompt
 * (PRD §5.3, §5.8, C-API-77).
 */
import { digestPrompt } from "../core/input/prompt-digest.ts";
import {
  acceptanceSignalForSession,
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

/** Codex echoes the pasted text after trimming and normalizing line breaks. */
const codexAcceptanceSignal = createAcceptanceSignal(normalizeCodexPastedPayload);

export const codexTurnIdentity: NativeTurnReader = {
  prepareAcceptance: (payload, prepared) => {
    // Payload is already sanitized by the physical paste writer: normalize once per owner.
    const submitted = codexAcceptanceSignal.pastedText(payload);
    if (prepared) prepared.normalizedPromptDigest = digestPrompt(submitted);
    return (event) =>
      codexAcceptanceSignal.submittedText(event) === submitted ? turnId(event) : undefined;
  },
};

/** A live Codex session's turn identity and paste echo, keyed on the session. */
export function registerCodexTurnReaders(session: object): void {
  registerNativeTurnReader(session, codexTurnIdentity);
  registerAcceptanceSignal(session, codexAcceptanceSignal);
}

/** Digest a native submit using the same registered canonical form as its physical paste. */
export function codexSubmittedDigest(session: object, prompt: string): string {
  return acceptanceSignalForSession(session).submittedDigest({
    hook_event_name: "UserPromptSubmit",
    prompt,
  });
}

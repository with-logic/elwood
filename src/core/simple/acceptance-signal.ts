/**
 * Positive acceptance of one pasted prompt from shared hook evidence, and the per-session
 * registry an adapter uses to say how its submit hook echoes that paste (PRD §5.8,
 * C-API-48, C-CLAUDE-25).
 */

import { digestPrompt } from "../input/prompt-digest.ts";
import { sanitizePasteText } from "../input/sanitize.ts";
import { hasSynthesizedPrompt } from "./synthesized-prompt.ts";
import type { AcceptanceSignalReader, TurnBoundaryHook } from "./turn-types.ts";

type NativeSubmit = TurnBoundaryHook & {
  readonly hook_event_name: "UserPromptSubmit";
  readonly prompt: string;
};

const unchanged = (text: string) => text;

/** Only a native submission counts as competition when deciding whether a later Stop confirms a paste. */
export function isNativePromptSubmit(event: TurnBoundaryHook): event is NativeSubmit {
  return (
    event.hook_event_name === "UserPromptSubmit" &&
    event.prompt !== undefined &&
    !hasSynthesizedPrompt(event)
  );
}

/** Compare the adapter's canonical paste and echo. A backstop watch can digest each separately. */
export function createAcceptanceSignal(
  pastedText: (payload: string) => string,
  nativeText: (prompt: string, hook: TurnBoundaryHook) => string = unchanged,
  digests = {
    pastedDigest: (payload: string) => digestPrompt(pastedText(payload)),
    submittedDigest: (hook: NativeSubmit) => digestPrompt(nativeText(hook.prompt, hook)),
  },
  acceptsStop: (hook: TurnBoundaryHook) => boolean = () => true,
) {
  const submittedText = (hook: TurnBoundaryHook) =>
    isNativePromptSubmit(hook) ? nativeText(hook.prompt, hook) : undefined;
  const accepts: AcceptanceSignalReader = (hook, prompt) => {
    if (hook.hook_event_name === "Stop") return acceptsStop(hook);
    const submitted = submittedText(hook);
    return submitted !== undefined && submitted === pastedText(sanitizePasteText(prompt));
  };
  return Object.assign(accepts, { pastedText, submittedText }, digests);
}

export const defaultAcceptanceSignal = createAcceptanceSignal(unchanged);
type AcceptanceSignal = typeof defaultAcceptanceSignal;
const acceptanceSignalsBySession = new WeakMap<object, AcceptanceSignal>();

/**
 * A live adapter registers the acceptance reader built from its submit hook's paste echo. Keyed
 * on the live session so every facade over it gets the same reader from one registration; a
 * session that registers none silently uses the exact-match default.
 */
export function registerAcceptanceSignal(session: object, reader: AcceptanceSignal): void {
  acceptanceSignalsBySession.set(session, reader);
}

/** The reader a live session registered, else the exact-match default. */
export function acceptanceSignalForSession(session: object): AcceptanceSignal {
  return acceptanceSignalsBySession.get(session) ?? defaultAcceptanceSignal;
}

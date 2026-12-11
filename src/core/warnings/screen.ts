/** Content-free diagnostics for failed native screen checks (PRD §5.4, §5.7, C-ATTN-15). */
import type { ElwoodAgentKind } from "../activity/index.ts";

const messages = {
  startup_composer: "Elwood could not recognize the configured composer or a known startup dialog.",
  dialog: "Elwood could not identify the native option dialog.",
  model_picker: "Elwood could not parse the model picker layout.",
} as const;

export function screenUnrecognizedWarning(
  elwoodSessionId: string,
  agent: ElwoodAgentKind,
  check: keyof typeof messages,
) {
  return Object.freeze({
    elwoodSessionId,
    agent,
    source: "terminal",
    severity: "warning",
    code: "screen_unrecognized",
    raw: "screen_unrecognized",
    check,
    message: messages[check],
  } as const);
}

export type ScreenUnrecognizedWarning = ReturnType<typeof screenUnrecognizedWarning>;

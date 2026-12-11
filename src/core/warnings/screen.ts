/** Content-free diagnostics for failed native screen checks (PRD §5.4, §5.7, C-ATTN-15). */
import type { ElwoodAgentKind } from "../activity/index.ts";

type ScreenCheck = "startup_composer" | "dialog" | "model_picker" | "input_target";

const diagnostics = {
  startup_composer: {
    check: "startup_composer",
    message: "Elwood could not recognize the configured composer or a known startup dialog.",
  },
  dialog: { check: "dialog", message: "Elwood could not identify the native option dialog." },
  input_target: {
    check: "input_target",
    message: "Queued input is waiting for a recognized native composer.",
  },
  model_picker: {
    check: "model_picker",
    message: "Elwood could not parse the model picker layout.",
  },
} as const satisfies { [Check in ScreenCheck]: { check: Check; message: string } };

export function screenUnrecognizedWarning(
  elwoodSessionId: string,
  agent: ElwoodAgentKind,
  check: ScreenCheck,
) {
  return Object.freeze({
    elwoodSessionId,
    agent,
    source: "terminal",
    severity: "warning",
    code: "screen_unrecognized",
    raw: "screen_unrecognized",
    ...diagnostics[check],
  } as const);
}

export type ScreenUnrecognizedWarning = ReturnType<typeof screenUnrecognizedWarning>;

export function composerDraftPendingWarning(elwoodSessionId: string) {
  return Object.freeze({
    elwoodSessionId,
    agent: "codex",
    source: "terminal",
    severity: "warning",
    code: "composer_draft_pending",
    raw: "composer_draft_pending",
    message: "Queued input is waiting for Codex to repaint its draft or empty composer.",
  } as const);
}

export type ComposerDraftPendingWarning = ReturnType<typeof composerDraftPendingWarning>;

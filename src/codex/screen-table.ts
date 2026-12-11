/**
 * Codex rendered-screen fact table for turn-state and attention detection.
 * Implements PRD §5.3, C-API-28, C-TURN-01 through C-TURN-05, and C-ATTN-01
 * through C-ATTN-03.
 */

import type { ScreenFactRule, ScreenFactTable } from "../core/screen-facts.ts";
import { withTrustBlockingRules } from "../core/trust/blocking.ts";
import type { TrustClearance } from "../core/trust/clearance.ts";
import { blockingQuestionVisible } from "./questions/chrome.ts";
import { codexComposerClearance } from "./screen/clearance.ts";
import { codexResumeLoading } from "./screen/resume.ts";
import {
  CodexRetainedComposerHold,
  type RetainedFrameReader,
} from "./screen/retained-clearance.ts";
import {
  codexStreamingHintEndsFrame,
  codexWorkingScreen,
  codexWorkingTitle,
} from "./screen/working.ts";
import { codexUpdatePromptVisible } from "./update/recognition.ts";
import { CodexUpdatePromptTracker } from "./update/tracker.ts";

export { codexComposerClearance as codexTrustClearance } from "./screen/clearance.ts";

const turnDialogs = {
  approval: "codex-approval-dialog",
  question: "codex-native-question",
} as const;
const turnDialogRuleIds: ReadonlySet<string> = new Set(Object.values(turnDialogs));

export function matchesOnlyCodexTurnDialogs(ruleIds: readonly string[]): boolean {
  return ruleIds.length > 0 && ruleIds.every((id) => turnDialogRuleIds.has(id));
}

const verifiedAgainst =
  "codex-cli 0.142.5; work pulses/questions: 0.163.0; resume: 0.164.0; ultra composer: 0.169.0; standalone question footer: 0.171.0; Plan-mode hint badge, parked question cursor, pending answers and wrapped question footers: 0.172.0; ruled composer, streaming hint, approval, questions, update offer, resume, interrupt and Plan mode: 0.174.0";

/**
 * Original rules verified against codex-cli 0.142.5; 0.163.0 captures additionally
 * verify pulsing work and native question panels, and 0.172.0 captures its Plan-mode
 * hint badge, parked question cursor, pending answers and question footers wrapped in a
 * narrow pane. The working spinner renders
 * "• Working (3s • esc to interrupt)", the interrupt banner renders
 * "■ Conversation interrupted", and the idle composer marker is a
 * line-leading "›" ("»" at ultra effort). Approval dialogs ask "Would you like to run the following
 * command?" (or an apply-patch variant) with a numbered option list and a
 * "Press enter to confirm or esc to cancel" footer; the dialog also renders a
 * "›" option caret, so the turn watcher's blocking-prompt guard keeps that
 * from reading as an idle composer. The OSC window title carries a
 * braille-spinner glyph (U+2800–U+28FF) while a turn runs and the plain
 * directory name when idle. The update-prompt rule takes its matcher as a
 * parameter: production injects per-session update generation tracking and a
 * retained input hold until positive native composer clearance. Both belong to
 * this table; startup automation only needs update generation tracking. A resumed
 * 0.164.0 session first paints "Resuming session…" above its composer, before it
 * loads the conversation under a working title (docs/cli-behavior.md, "Resume
 * lifecycle"); C-TURN-03 resume settling reads that placeholder. 0.174.0 captures verify
 * the composer between `─` rules, and the streaming hint row "← for agents · esc to
 * interrupt" that replaces the working row while a reply streams: a working token only as the
 * last row Codex draws (C-CODEX-29). The other 0.174.0 screens matched 0.173.0's.
 */
function codexScreenFactRules(updatePromptVisible: (frame: string) => boolean): ScreenFactRule[] {
  return [
    { id: "codex-composer-marker", fact: "composer_visible", all: [/^\s*[›»]/m] },
    { id: "codex-resume-loading", fact: "resume_loading_visible", all: [codexResumeLoading] },
    { id: "codex-working-spinner", fact: "working_visible", all: [codexWorkingScreen] },
    {
      id: "codex-working-hint",
      fact: "working_visible",
      match: codexStreamingHintEndsFrame,
    },
    {
      id: "codex-working-title",
      fact: "working_visible",
      region: "title",
      all: [codexWorkingTitle],
    },
    {
      id: "codex-interrupt-banner",
      fact: "interrupt_complete_visible",
      all: [/Conversation interrupted/],
    },
    {
      id: turnDialogs.approval,
      fact: "blocking_prompt_visible",
      all: [/Would you like to|Allow command\?/i, /Press enter to confirm or esc to cancel/i],
    },
    { id: "codex-update-prompt", fact: "blocking_prompt_visible", match: updatePromptVisible },
    {
      id: turnDialogs.question,
      fact: "blocking_prompt_visible",
      match: blockingQuestionVisible,
    },
  ];
}

/** The stateless table (single-frame update matcher) for frame-level fact tests. */
export const codexScreenFactTable: ScreenFactTable = {
  agent: "codex",
  verifiedAgainst,
  rules: codexScreenFactRules(codexUpdatePromptVisible),
};

/**
 * The table a session actually runs: a per-session update-prompt tracker plus the
 * shared per-agent trust blocking rules (C-ATTN-03; PRD §5.1). An `always`-answered
 * prompt (hook trust) is auto-handled and never blocks, so `blockingTrustSpecs`
 * already excludes it even when autotrust is off.
 */
export function codexScreenFactTableForTrustPolicy(
  autotrust: boolean,
  clearsInput?: TrustClearance,
  readFrame?: RetainedFrameReader,
): ScreenFactTable {
  const updatePrompt = new CodexUpdatePromptTracker();
  const retained = new CodexRetainedComposerHold(clearsInput ?? codexComposerClearance, readFrame);
  let holdWithoutAppearance = false;
  const tracked: ScreenFactTable = {
    agent: "codex",
    verifiedAgainst,
    rules: codexScreenFactRules((frame) => {
      const visible = updatePrompt.observe(frame);
      const held = retained.observe(frame, visible);
      holdWithoutAppearance = held && !visible;
      return visible;
    }),
  };
  const table = withTrustBlockingRules(tracked, "codex", autotrust);
  return {
    ...table,
    automationOwnedFallback: "codex-unidentified-dialog",
    rules: [
      ...table.rules,
      // Specific approval/trust rules keep their diagnostic identity.
      {
        id: "codex-unidentified-dialog",
        fact: "blocking_prompt_visible",
        fallback: true,
        match: (frame) => holdWithoutAppearance && !table.trustGateVisible(frame),
      },
    ],
  };
}

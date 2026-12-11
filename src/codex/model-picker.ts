/**
 * Codex /model picker automation spec.
 * Implements PRD §5.7, C-API-23, and C-API-24.
 */

import { sendPickerInput } from "../core/models/input.ts";
import { isOwnCompletePicker, type ModelPickerSpec } from "../core/models/picker.ts";
import {
  bottomDialogCandidate,
  bottomDialogRow,
  codexModelPickerHeader,
  type DialogGrammar,
  ownOperation,
  parseCodexModelPicker,
} from "../core/models/rows.ts";
import { waitForScreen } from "../core/models/tui-screen.ts";
import {
  isModelViewportCandidate,
  isVouchedModelViewportCandidate,
} from "../core/models/viewport/candidate.ts";
import { parseModelViewport } from "../core/models/viewport/parse.ts";
import {
  type CodexReasoningEffort,
  codexReasoningEfforts,
  knownReasoningEffort,
} from "../core/reasoning-effort.ts";
import { codexChangeNotice } from "./models/change-notice.ts";
import {
  codexModelFooter,
  isCodexHintClause,
  codexViewportGrammar as pickerGrammar,
} from "./models/grammar.ts";
import { codexComposerClearance } from "./screen/clearance.ts";
import type { observeCodexAppliedSettings } from "./transcript/applied-settings.ts";

const reasoningHeader = /Select Reasoning Level/;
// Both screens close with `Press enter to confirm or esc to go back` on 0.154.0 and with
// `enter select · esc back` / `enter default · s session · esc back` on 0.164.0.
const footer = codexModelFooter;
const reasoningGrammar: DialogGrammar = {
  header: reasoningHeader,
  footer,
  isFooterClause: isCodexHintClause,
};

export const codexModelPicker: ModelPickerSpec = {
  agent: "codex",
  // Text alone proves no wrapped footer or 0.174 rule; a session overrides this with its live
  // clearance.
  isClear: codexComposerClearance,
  isCandidate: (text) =>
    isModelViewportCandidate(text, pickerGrammar) ||
    bottomDialogCandidate(text, pickerGrammar) ||
    bottomDialogCandidate(text, reasoningGrammar),
  // The reasoning screen is the follow-up stage, never the picker's window.
  isOwnPickerWindow: (text, authority) =>
    authority.opened && isVouchedModelViewportCandidate(text, pickerGrammar),
  hasPickerHeader: (text) => codexModelPickerHeader.test(text),
  // Codex's switch does not interpose a separate confirmation for the caller.
  requiresCallerDecision: () => false,
  activeDialog: (text, authority) => {
    // Nothing on screen is our dialog unless we opened one; the grammar below only has to
    // locate Elwood's own dialog, never adjudicate arbitrary agent output (C-API-24).
    if (!authority.opened) return undefined;
    if (parseModelViewport(text, pickerGrammar) !== undefined) return "picker";
    const picker = bottomDialogRow(text, pickerGrammar);
    const level = bottomDialogRow(text, reasoningGrammar);
    if (picker < 0 && level < 0) return undefined;
    return level > picker ? "follow-up" : "picker";
  },
  parse: (text) => parseModelViewport(text, pickerGrammar) ?? parseCodexModelPicker(text),
  // No `enrichOptions` here: when Codex draws no `(default)` marker (0.164 never does), each
  // listing reads the configured default from the SESSION's config.toml, so the session
  // binds it (`CodexSessionImpl.picker`, PRD §5.3).
  // Enter confirms the model, then Codex asks for a reasoning level with the
  // cursor pre-set on that model's default; a second Enter keeps it.
  apply: codexModelApply(),
};

export function codexModelApply(
  observe?: () => ReturnType<typeof observeCodexAppliedSettings>,
): ModelPickerSpec["apply"] {
  return async (io, timeoutMs, id, beforeOpen) => {
    // Enter CONFIRMS a model, so it is revalidated against the operation's own picker
    // rather than a bare header a transcript could print (C-API-24).
    await sendPickerInput(io, "\r", isOwnCompletePicker(codexModelPicker));
    await waitForScreen(
      io.terminal,
      (text) => reasoningHeader.test(text),
      timeoutMs,
      "codex reasoning level screen",
      io.signal,
    );
    // Same for the reasoning stage: only our own follow-up may receive this Enter.
    let read: ReturnType<typeof observeCodexAppliedSettings>;
    let highlightedEffort: CodexReasoningEffort | undefined;
    let effortLabel: string | undefined;
    let beforeEffortEnter = "";
    await sendPickerInput(io, "\r", (text) => {
      if (codexModelPicker.activeDialog(text, ownOperation) !== "follow-up") return false;
      // Capture the chosen row and the rollout's EOF at the final, guarded write.
      // The CLI can commit its record before sendInput's promise settles.
      const region = text.slice(text.lastIndexOf("Select Reasoning Level"));
      effortLabel = /^\s*›\s*(?:\d+\.\s+)?(extra high|\w+)\b/im.exec(region)?.[1]?.toLowerCase();
      highlightedEffort = knownReasoningEffort(
        effortLabel === "extra high" ? "xhigh" : effortLabel,
        codexReasoningEfforts,
      );
      beforeEffortEnter = text;
      read = observe?.();
      return true;
    });
    const model = id.toLowerCase();
    const matchesNotice = codexChangeNotice(
      model,
      highlightedEffort,
      beforeOpen,
      beforeEffortEnter,
    );
    return {
      label: "codex model change confirmation",
      matches(text) {
        const applied = read?.();
        if (applied === "pending") return false;
        if (applied && applied.model !== model) return false;
        const appliedEffort = applied?.effort;
        if (highlightedEffort !== undefined && appliedEffort !== undefined)
          return appliedEffort === highlightedEffort;
        // setModel has no effort argument. A highlighted row with unfamiliar
        // copy provides no expected level to compare with the applied record.
        if (
          effortLabel !== undefined &&
          knownReasoningEffort(appliedEffort, codexReasoningEfforts) !== undefined
        )
          return true;
        return !reasoningHeader.test(text) && matchesNotice(text);
      },
    };
  };
}

/**
 * Claude /model picker automation spec.
 * Implements PRD §5.3, C-API-23, and C-API-24.
 */

import { elwoodError } from "../core/errors.ts";
import { arrowDown, arrowUp } from "../core/input/constants.ts";
import { sendPickerInput } from "../core/models/input.ts";
import {
  isOwnCompletePicker,
  type ModelChangeConfirmation,
  type ModelPickerIo,
  type ModelPickerSpec,
} from "../core/models/picker.ts";
import {
  bottomDialogCandidate,
  bottomDialogRow,
  claudeModelPickerHeader,
} from "../core/models/rows.ts";
import { waitForScreen } from "../core/models/tui-screen.ts";
import {
  isModelViewportCandidate,
  isVouchedModelViewportCandidate,
} from "../core/models/viewport/candidate.ts";
import { parseModelViewport } from "../core/models/viewport/parse.ts";
import type { ClaudeReasoningEffort } from "../core/reasoning-effort.ts";
import type { ClaudeEventMap } from "../core/types.ts";
import type { TypedEmitter } from "../events/emitter.ts";
import type { ElwoodTerminal } from "../terminal/headless.ts";
import { claudeLastComposerClearance } from "./composer/last.ts";
import {
  affirmativeCacheEffort,
  type ClaudeSwitchConfirmation,
  isClaudeIdleComposer,
  isClaudeSwitchConfirmation,
  isClaudeSwitchShell,
  parseClaudeSwitchConfirmation,
} from "./model-switch-confirmation.ts";
import { ClaudeModelCommands, type ReadModelCommand } from "./models/command-reader.ts";
import {
  claudeCleanupGrammar,
  pickerEffort,
  claudeViewportGrammar as pickerGrammar,
} from "./models/grammar.ts";
import { parseClaudeModelPicker } from "./models/parse.ts";
import { claudeModelTarget } from "./models/selector.ts";
import { liveClaudeClearance } from "./screen-table.ts";

const enterKey = "\r";

export const claudeModelPicker: ModelPickerSpec = {
  agent: "claude",
  target: claudeModelTarget,
  isClear: claudeLastComposerClearance,
  isCandidate: (text) =>
    isModelViewportCandidate(text, pickerGrammar) ||
    bottomDialogCandidate(text, pickerGrammar) ||
    isClaudeSwitchShell(text),
  isOwnPickerWindow: (text, authority) =>
    authority.opened &&
    (isVouchedModelViewportCandidate(text, pickerGrammar) ||
      parseModelViewport(text, claudeCleanupGrammar) !== undefined),
  hasPickerHeader: (text) => claudeModelPickerHeader.test(text),
  isCallerDialog: (text) => parseClaudeSwitchConfirmation(text)?.isCacheWarning === false,
  // A PreModelSwitch hook confirmation shares the warning's shell but is the caller's.
  activeDialog: (text, authority) => {
    // Nothing on screen is our dialog unless we opened one; the grammar below only has to
    // locate Elwood's own dialog, never adjudicate arbitrary agent output (C-API-24).
    if (!authority.opened) return undefined;
    // A complete confirmation is ours only when it is the cache warning; a hook's
    // confirmation wears the same shell and belongs to the caller.
    const confirmation = parseClaudeSwitchConfirmation(text);
    if (confirmation !== undefined) return confirmation.isCacheWarning ? "follow-up" : undefined;
    // The title without its options yet: hold input on it, but never write to it.
    if (isClaudeSwitchShell(text)) return "painting";
    return parseModelViewport(text, pickerGrammar) !== undefined ||
      bottomDialogRow(text, pickerGrammar) >= 0
      ? "picker"
      : undefined;
  },
  parse: (text) =>
    parseModelViewport(text, pickerGrammar) ?? parseClaudeModelPicker(text, pickerGrammar.scroll),
  apply: (io, timeoutMs, id) => applyClaudeModel(io, timeoutMs, id),
};

/** Scope command evidence and live screen checks to this session. */
export function claudeSessionModelPicker(
  emitter: TypedEmitter<ClaudeEventMap>,
  readTerminal: () => ElwoodTerminal,
  nativeSessionId: () => string | null | undefined,
): ModelPickerSpec {
  const commands = new ClaudeModelCommands(nativeSessionId);
  emitter.on("hook", (event) => commands.observeHook(event));
  return {
    ...claudeModelPicker,
    apply: (io, timeout, id) => applyClaudeModel(io, timeout, id, commands),
    isClear: liveClaudeClearance(readTerminal, claudeLastComposerClearance),
  };
}

/** Apply the native session-only selection, rebaselining after any built-in cache confirmation. */
async function applyClaudeModel(
  io: ModelPickerIo,
  timeoutMs: number,
  id: string,
  commands?: ClaudeModelCommands,
): Promise<ModelChangeConfirmation> {
  const { baselineAtWrite, complete } = observeClaudeSelection(id, commands);
  // Enter or a number key on the picker would change the user's default.
  await sendPickerInput(
    io,
    "s",
    baselineAtWrite(isOwnCompletePicker(claudeModelPicker), pickerEffort),
  );
  const next = await waitForScreen(
    io.terminal,
    (text) => cacheConfirmationWithCursor(text) || complete(text),
    timeoutMs,
    "claude model switch confirmation or idle composer",
    io.signal,
  );
  const confirmation = parseClaudeSwitchConfirmation(next);
  const label = "Claude model command result or idle composer";
  if (confirmation?.isCacheWarning === true) {
    await confirmCacheWarning(
      io,
      timeoutMs,
      confirmation,
      baselineAtWrite(affirmativeCacheConfirmation, affirmativeCacheEffort),
    );
    await waitForScreen(io.terminal, complete, timeoutMs, label, io.signal);
  }
  return { label, matches: complete };
}

async function confirmCacheWarning(
  io: ModelPickerIo,
  timeoutMs: number,
  confirmation: ClaudeSwitchConfirmation,
  baselineAtWrite: (text: string) => boolean,
) {
  const delta = confirmation.affirmativeIndex - confirmation.selectedIndex;
  const key = delta > 0 ? arrowDown : arrowUp;
  for (let step = 0; step < Math.abs(delta); step += 1)
    await sendPickerInput(io, key, cacheConfirmationWithCursor, true);
  await waitForScreen(
    io.terminal,
    affirmativeCacheConfirmation,
    timeoutMs,
    "active Claude cache confirmation before apply",
    io.signal,
  );
  await sendPickerInput(io, enterKey, baselineAtWrite, true);
}

function observeClaudeSelection(id: string, commands?: ClaudeModelCommands) {
  let read: ReadModelCommand | undefined;
  let sawIdleComposer = false;
  let effort: ClaudeReasoningEffort | undefined;
  const baselineAtWrite =
    (
      expected: (text: string) => boolean,
      effortOnScreen: (text: string) => ClaudeReasoningEffort | undefined,
    ) =>
    (text: string) => {
      if (!expected(text)) return false;
      effort = effortOnScreen(text) ?? effort;
      read = commands?.begin(id, effort);
      sawIdleComposer = false;
      return true;
    };
  const complete = (text: string) => {
    if (isClaudeSwitchShell(text) || isClaudeSwitchConfirmation(text)) return false;
    const result = read?.();
    if (result === "rejected")
      throw elwoodError(
        "model_automation_failed",
        "Claude did not apply the requested model or effort.",
      );
    if (result === "pending") return false;
    if (result === "applied") return !claudeModelPicker.isCandidate(text);
    sawIdleComposer ||= isClaudeIdleComposer(text) && !claudeModelPickerHeader.test(text);
    return sawIdleComposer;
  };
  return { baselineAtWrite, complete };
}

function cacheConfirmationWithCursor(text: string): boolean {
  const confirmation = parseClaudeSwitchConfirmation(text);
  return confirmation?.isCacheWarning === true && confirmation.selectedIndex >= 0;
}

function affirmativeCacheConfirmation(text: string): boolean {
  const confirmation = parseClaudeSwitchConfirmation(text);
  return (
    confirmation?.isCacheWarning === true &&
    confirmation.selectedIndex === confirmation.affirmativeIndex
  );
}

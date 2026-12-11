/** Replay Claude's recorded post-turn model dialogs through the live picker grammar (C-ATTN-04). */
import { expect, test, vi } from "vitest";
import { claudeModelPicker } from "../../src/claude/model-picker.ts";
import { parseClaudeSwitchConfirmation } from "../../src/claude/model-switch-confirmation.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import {
  asScreen,
  claudeHookSwitchConfirmationWithCacheReason,
  claudeModelCacheConfirmation341,
} from "../helpers/model-pickers.ts";

const changedCopy = claudeModelCacheConfirmation341
  .toUpperCase()
  .replace("SWITCH MODEL?", "Switch   MODEL?")
  .replace("YES, SWITCH TO", "YES, SWITCH   TO")
  .replace("NO, GO BACK", "NO, GO   BACK")
  .replace("HISTORY GETS RE-READ.", "HISTORY   GETS\n   RE-READ ON THE NEXT TURN.");
const hook = claudeHookSwitchConfirmationWithCacheReason.replace(
  "A PreModelSwitch hook asked you to confirm",
  "A PREMODELSWITCH hook\n  asked    you to confirm",
);

test.each([
  ["complete native warning", changedCopy, undefined],
  [
    "a switch after quoted hook discussion",
    [
      "⏺ A previous run displayed:",
      "  Switch model?",
      "  A PreModelSwitch hook asked you to confirm",
      "",
      "❯ /model",
      "",
      "────────────────────",
      changedCopy,
    ].join("\n"),
    undefined,
  ],
  [
    "an earlier title followed by a discussion of hooks",
    ["Switch model?", "PreModelSwitch is a hook name.", "", changedCopy].join("\n"),
    undefined,
  ],
  ["hook reason quoting the warning", hook, "hook_requested"],
  [
    "hook reason with a title row",
    hook.replace("Your next", "Switch   model?\nYour next"),
    "hook_requested",
  ],
  ["missing cost warning", changedCopy.replace("SLOWER", "DIFFERENT"), "cache_cost"],
  [
    "wrong cache subject",
    changedCopy.replace("CURRENT MODEL", "CURRENT EFFORT LEVEL"),
    "cache_subject",
  ],
  ["unfinished explanation", changedCopy.replace("NEXT TURN.", "NEXT TURN"), "cache_reread"],
  ["changed word", changedCopy.replace("RE-READ ON", "RE-READABLE ON"), "cache_reread"],
] as const)("C-ATTN-04 %s in the current switch dialog", async (_name, screen, failedPart) => {
  vi.useFakeTimers();
  const terminal = createHeadlessTerminal({ cols: 120, rows: 20 }, () => undefined);
  try {
    const written = terminal.writeOutput(asScreen(screen));
    await vi.runAllTimersAsync();
    await written;
    const text = terminal.snapshot().text;
    const dialog = parseClaudeSwitchConfirmation(text);
    expect(dialog).toBeDefined();
    expect(dialog?.failedPart).toBe(failedPart);
    expect(claudeModelPicker.activeDialog(text, { opened: true })).toBe(
      failedPart === undefined ? "follow-up" : undefined,
    );
  } finally {
    terminal.dispose();
    vi.useRealTimers();
  }
});

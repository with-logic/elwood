/** Replay Claude's recorded post-turn model dialogs through the live picker grammar (C-ATTN-04). */
import { expect, test, vi } from "vitest";
import { claudeModelPicker } from "../../src/claude/model-picker.ts";
import {
  affirmativeCacheEffort,
  parseClaudeSwitchConfirmation,
} from "../../src/claude/model-switch-confirmation.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import {
  asScreen,
  claudeEffortCacheConfirmation,
  claudeHookSwitchConfirmationWithCacheReason,
  claudeModelCacheConfirmation341,
  claudeModelCacheConfirmationOnNo,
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
  ["complete native warning", changedCopy, "cache_warning", "follow-up"],
  [
    "effort switch with changed wording",
    claudeEffortCacheConfirmation
      .toUpperCase()
      .replace("EFFORT LEVEL", "EFFORT   LEVEL")
      .replace("ON YOUR NEXT MESSAGE.", "ON THE NEXT TURN."),
    "cache_warning",
    "follow-up",
  ],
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
    "cache_warning",
    "follow-up",
  ],
  [
    "an earlier title followed by a discussion of hooks",
    ["Switch model?", "PreModelSwitch is a hook name.", "", changedCopy].join("\n"),
    "cache_warning",
    "follow-up",
  ],
  ["hook reason quoting the warning", hook, "hook_requested", undefined],
  [
    "hook reason with a title row",
    hook.replace("Your next", "Switch   model?\nYour next"),
    "hook_requested",
    undefined,
  ],
  ["missing cost warning", changedCopy.replace("SLOWER", "DIFFERENT"), "missing_cost", undefined],
  [
    "wrong cache subject",
    changedCopy.replace("CURRENT MODEL", "CURRENT EFFORT LEVEL"),
    "missing_subject",
    undefined,
  ],
  [
    "unfinished explanation",
    changedCopy.replace("NEXT TURN.", "NEXT TURN"),
    "missing_reread",
    undefined,
  ],
  [
    "changed word",
    changedCopy.replace("RE-READ ON", "RE-READABLE ON"),
    "missing_reread",
    undefined,
  ],
] as const)("C-ATTN-04 %s in the current switch dialog", async (_name, screen, kind, stage) => {
  vi.useFakeTimers();
  const terminal = createHeadlessTerminal({ cols: 120, rows: 20 }, () => undefined);
  try {
    const written = terminal.writeOutput(asScreen(screen));
    await vi.runAllTimersAsync();
    await written;
    const text = terminal.snapshot().text;
    const dialog = parseClaudeSwitchConfirmation(text);
    expect(dialog).toEqual({ kind, affirmativeIndex: 0, selectedIndex: 0 });
    expect(claudeModelPicker.activeDialog(text, { opened: true })).toBe(stage);
  } finally {
    terminal.dispose();
    vi.useRealTimers();
  }
});

test("C-ATTN-04 a normalized warning keeps the selected No distinct from the affirmative row", () => {
  const text = claudeModelCacheConfirmationOnNo
    .toUpperCase()
    .replace("NO, GO BACK", "NO, GO   BACK");
  expect(parseClaudeSwitchConfirmation(text)).toEqual({
    kind: "cache_warning",
    affirmativeIndex: 0,
    selectedIndex: 1,
  });
});

test("C-API-24 the recased effort warning confirms the level in the selected action", () => {
  const text = claudeEffortCacheConfirmation
    .toUpperCase()
    .replace("SWITCH TO XHIGH", "SWITCH   TO XHIGH");
  expect(parseClaudeSwitchConfirmation(text)?.kind).toBe("cache_warning");
  expect(affirmativeCacheEffort(text)).toBe("xhigh");
});

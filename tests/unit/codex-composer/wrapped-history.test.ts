/** Complete user-history provenance preserves recovery without clearing menus (C-API-31/C-API-56). */
import { afterEach, expect, test } from "vitest";
import { hasNativeDialogEvidence } from "../../../src/codex/screen/clearance.ts";
import * as codex from "../../codex/helpers.ts";
import { codexSmallComposer } from "../../fixtures/trust-composer.ts";
import { composerFrame, withComposerSession } from "./session-fixture.ts";

afterEach(() => codex.resetFakes());
const wrap = "› Help me with\n  this codebase";
const histories: readonly {
  readonly name: string;
  readonly history: string;
  readonly allowed: boolean;
  readonly modelOnly?: boolean;
}[] = [
  { name: "complete wrapped user", history: `${wrap}\n\n• Prior reply`, allowed: true },
  {
    name: "unwrapped user",
    history: "› Help me with this codebase\n\n• Prior reply",
    allowed: true,
  },
  { name: "unfinished wrap", history: wrap, allowed: false },
  {
    name: "unfinished wrap without a startup prelude",
    history: wrap,
    allowed: false,
    modelOnly: true,
  },
  {
    name: "complete wrap without a startup prelude",
    history: `${wrap}\n\n• Prior reply`,
    allowed: true,
    modelOnly: true,
  },
  {
    name: "native choices before reply",
    history: "› 1. Trust and continue\n  2. Quit\n\n• Prior reply",
    allowed: false,
  },
  { name: "unknown boundary", history: `${wrap}\nUnknown dialog\n• Prior reply`, allowed: false },
  ...(
    [
      [
        "captured dated work summary",
        "\n▸ Worked for 7m 55s • Dec 12 at 1:47 PM\n\n\n• Done",
        true,
      ],
      ["sub-second work summary", "\n▸ Worked for <1s • 3:00 AM\n\n• Done", true],
      ["afternoon summary", "\n▸ Worked for 14s • 3:45 PM\n\n• Done", true],
      ["midnight summary", "\n▸ Worked for 14s • 00:00\n\n• Done", true],
      ["dated 24-hour summary", "\n▸ Worked for 14s • Dec 12 at 23:59\n\n• Done", true],
      ["invalid hour", "\n▸ Worked for 14s • 24:00\n\n• Done", false],
      ["invalid minute", "\n▸ Worked for 14s • 15:60\n\n• Done", false],
      ["24-hour summary without reply", "\n▸ Worked for 14s • 15:45\n\n", false],
      ["partial summary without reply", "\n▸ Worked for 14s • 3:00 AM\n\n", false],
      ["missing leading separator", "▸ Worked for 14s • 3:00 AM\n\n• Done", false],
      ["missing reply separator", "\n▸ Worked for 14s • 3:00 AM\n• Done", false],
      [
        "working instead of reply",
        "\n▸ Worked for 14s • 3:00 AM\n\n• Working (1s • esc to interrupt)",
        false,
      ],
      [
        "dialog instead of reply",
        "\n▸ Worked for 14s • 3:00 AM\n\nWould you like to proceed?",
        false,
      ],
      ["unfamiliar summary", "\n▸ Worked for a while\n\n• Done", false],
      ["approval", "\n✔ You approved codex to run ls this time", true],
      ["approval after a summary", "\n▸ Worked for 9s • 3:00 AM\n\n✔ You approved codex", true],
      ["unfamiliar notice", "\n✦ Something new happened", true],
      ["unfamiliar notice after a summary", "\n▸ Worked for 9s • 3:00 AM\n\nⓘ New", true],
      ["notice in emoji form", "\n⚠\ufe0f Heads up", true],
      ["information notice", "\nℹ Heads up", true],
      ["composer rule", "\n──────────", false],
      ["rule with text", "\n─ Worked for 9s ─────", false],
      ["summary symbol with other text", "\n▸ Something new", false],
      ["quiet working row", "\n◦ Working (3s • esc to interrupt)", false],
      ["quiet work with new wording", "\n◦ Thinking", false],
      ["spinner", "\n⠋ Loading", false],
      ["key hint", "\n⏎ to select", false],
      ["arrow hint", "\n↵ to select", false],
      [
        "notice directly below a summary",
        "\n▸ Worked for 9s • 3:00 AM\n✔ You approved codex",
        false,
      ],
      ["symbol without text", "\n✔", false],
      ["indented symbol after a summary", "\n▸ Worked for 9s • 3:00 AM\n\n  ✔ Yes", false],
      [
        "later menu after summary and reply",
        "\n▸ Worked for 14s • 3:00 AM\n\n• Done\n\n› Proceed\n  Cancel",
        false,
      ],
    ] as const
  ).map(([name, suffix, allowed]) => ({ name, history: `${wrap}\n${suffix}`, allowed })),
  {
    name: "native option boundary",
    history: `${wrap}\n› 1. Trust and continue\n  2. Quit\n• Prior reply`,
    allowed: false,
  },
  {
    name: "working is not a reply",
    history: `${wrap}\n\n• Working (3s • esc to interrupt)`,
    allowed: false,
  },
  // Codex 0.172 draws a question it asks as a `? ` cell; 0.163 drew `• `.
  {
    name: "question cell",
    history: `${wrap}\n\n? Which color?\n\n  • Amber\n  • Blue`,
    allowed: true,
  },
  {
    name: "question cell before reply",
    history: `${wrap}\n\n? Which color?\n\n  • Amber\n\n• Prior reply`,
    allowed: true,
  },
  {
    name: "wrapped question cell",
    history: `${wrap}\n\n? Which size of cluster should I create?\n  Is this for production?\n\n  • Small`,
    allowed: true,
  },
  { name: "question mark without cell", history: `${wrap}\n\n?Which color?`, allowed: false },
  { name: "bare question mark", history: `${wrap}\n\n?`, allowed: false },
  {
    name: "later menu",
    history: `${wrap}\n\n• Prior reply\n\n› Proceed\n  Cancel`,
    allowed: false,
  },
];

for (const payload of ["probe", ""]) {
  test.each(
    histories,
  )(`C-API-31/C-API-56/C-API-76 ${payload || "empty"} input below $name`, async ({
    history,
    allowed,
    modelOnly,
  }) => {
    await withComposerSession({ autotrust: false }, async ({ emit, settle, clear }) => {
      // Native model-footer-only layout is valid without startup welcome/tip rows.
      const idle = modelOnly
        ? "› Ask Codex to do anything\n  gpt-5.3-codex high"
        : codexSmallComposer;
      emit(composerFrame(history, payload, idle), payload);
      await settle();
      expect(clear(payload)).toBe(allowed);
    });
  });
}

test("C-API-76 a repaint ending at the summary's blank line retains the apparent menu", () => {
  expect(
    hasNativeDialogEvidence([...wrap.split("\n"), "", "▸ Worked for 14s • 3:00 AM", ""], true),
  ).toBe(true);
});

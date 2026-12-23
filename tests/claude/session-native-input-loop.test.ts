/**
 * Claude's native input loop decides over the screen's words (PRD §5.3, C-API-28, C-ATTN-15): its
 * recorded bracketed-paste enable on a composer whose footer words are new, with no version banner
 * left on screen, reaches `ready` and warns once, while an unnumbered menu or numbered choice under the caret still holds.
 */
import { expect, test, vi } from "vitest";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { startupPasteModes } from "../helpers/startup-paste-mode.ts";
import { start } from "./backstop-harness.ts";

const modes = startupPasteModes("claude-2.1.341/signals/plain-turn.code-mode-off");
/** The banner proves a composer by itself, so a footer alone carries proof once it has scrolled away. */
const renamed = claudeComposer
  .replace(
    "-- INSERT -- ⏵⏵ don't ask on (shift+tab to cycle) · ← for agents",
    "⏵⏵ turbo mode on (ctrl+t to toggle)",
  )
  .split("\n")
  .slice(3)
  .join("\n");
const startupComposer = expect.objectContaining({
  code: "screen_unrecognized",
  check: "startup_composer",
  source: "terminal",
});
const clear = "\u001b[2J\u001b[H";

test("C-API-28 C-ATTN-15 a Claude composer with new footer words is ready on the native input loop", async () => {
  const { session, draw, warnings } = await start();
  await draw(`${modes}${clear}${claudeTty(renamed)}`);
  await vi.advanceTimersByTimeAsync(600);
  expect(session.status).toBe("ready");
  expect(warnings).toEqual([startupComposer]);
  expect(JSON.stringify(warnings)).not.toContain("turbo");
});

test.each([
  ["an unnumbered menu", " Something new?\n\n ❯ Keep going\n   Stop here\n\n Enter to confirm"],
  ["a numbered choice", " Something new?\n\n ❯ 1. Keep going\n   2. Stop here"],
  [
    "a numbered list under a fenced caret",
    `${"─".repeat(40)}\n❯ \n${"─".repeat(40)}\n  1. Keep going\n  2. Stop here`,
  ],
])("C-API-28 %s under Claude's caret holds a native input loop, whatever its wording", async (_name, menu) => {
  const { session, draw, warnings } = await start();
  await draw(`${modes}${clear}${claudeTty(menu)}`);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(session.status).not.toBe("ready");
  expect(warnings).toEqual([]);
});

/**
 * A Claude menu Elwood's startup automation declines with Escape, its browser-tools prompt or
 * auto-mode offer, holds the readiness backstop's release while it is on screen, also when it
 * outlasts the Escape: Enter there would pick the menu's first option, enabling browser tools
 * or auto mode. Once a frame without it follows, the held input goes (PRD §5.3, C-API-76).
 */
import { expect, test, vi } from "vitest";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start, unknown } from "./backstop-harness.ts";

/** Claude's browser-tools prompt; Enter would choose `Yes, use my browser`. */
const browserTools =
  " Claude Code running in a browser?\n ❯ 1. Yes, use my browser\n   2. No, keep browser tools off";
/** Claude 2.1.332's auto-mode setup offer. */
const autoModeOffer = capturedFrame("claude-2.1.332/auto-mode-offer").trimEnd();

test.each([
  ["browser-tools prompt", browserTools],
  ["auto-mode offer", autoModeOffer],
])("C-API-76 Claude's %s holds held input while it outlasts Elwood's Escape", async (_, menu) => {
  const { session, statuses, paint, writes } = await start({
    initialSize: { cols: 200, rows: 40 },
  });
  // Elwood's own Escapes aside: the offer's decline repeats its key to verify it.
  const typed = () => writes().filter((write) => write !== "\u001b");
  const sent = session.sendMessage("hello");
  // Claude never removes the menu, whatever Elwood's Escape does.
  await paint(menu);
  await vi.advanceTimersByTimeAsync(45_000);
  expect(writes()).toContain("\u001b");
  expect(typed()).toEqual([]);
  expect(statuses).not.toContain("ready");
  await paint(unknown);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(typed()).toEqual([]);
  await paint(claudeTty(claudeComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(typed()).toEqual([paste("hello"), "\r"]);
});

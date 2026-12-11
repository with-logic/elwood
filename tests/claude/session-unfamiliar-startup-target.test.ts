/** Diagnostic simulation. A fully renamed first-launch chooser retains none of the denylist. */
import { expect, test, vi } from "vitest";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";

test("C-API-76 the backstop keeps queued input off a fully reworded Claude style picker", async () => {
  const h = await start({ initialSize: { cols: 200, rows: 45 } });
  const queued = h.session.sendMessage("fixture only");
  void queued.catch(() => undefined);
  await h.paint(
    capturedFrame("claude-2.1.339/startup/text-style-40")
      .trimEnd()
      .replace("Choose the text style", "Pick the display colors"),
  );
  await vi.advanceTimersByTimeAsync(backstopMs + 1_000);
  expect(h.warnings.map(({ code }) => code)).toContain("initial_ready_backstop");
  expect(h.writes()).toEqual([]);
  await h.draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste("fixture only"), "\r"]);
  await queued;
});

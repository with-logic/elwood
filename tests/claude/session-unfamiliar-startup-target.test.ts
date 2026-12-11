/** Hold and expire queued input on a reworded Claude first-launch chooser (C-API-76). */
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

test("C-API-76 an unfamiliar Claude startup target warns, expires and stays cancelled", async () => {
  const h = await start({ initialSize: { cols: 200, rows: 45 } });
  await h.paint(
    capturedFrame("claude-2.1.339/startup/text-style-40")
      .trimEnd()
      .replace("Choose the text style", "Pick the display colors"),
  );
  const sent = h.session.sendMessage("expire on startup");
  const settled = vi.fn();
  void sent.then(settled, settled);
  const expired = expect(sent).rejects.toMatchObject({ code: "wait_timeout" });
  await vi.advanceTimersByTimeAsync(119_999);
  expect(h.writes()).toEqual([]);
  expect(h.warnings.map(({ code }) => code)).toEqual([
    "screen_unrecognized",
    "initial_ready_backstop",
  ]);
  await vi.advanceTimersByTimeAsync(1);
  expect(h.warnings.map(({ code }) => code)).toEqual([
    "screen_unrecognized",
    "initial_ready_backstop",
    "screen_unrecognized",
  ]);
  vi.advanceTimersByTime(479_999);
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expired;
  await h.session.sendKeys("\u001b");
  await h.draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual(["\u001b"]);
});

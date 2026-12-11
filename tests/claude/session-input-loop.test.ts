/** Replay Claude's startup paste mode changes with and without Code Mode. Input stays held on
 * the captured login screen and goes to its idle composer
 * before the readiness deadline, without receiving a hook (PRD §5.3, C-API-28). */
import { expect, test, vi } from "vitest";
import { claudeComposer, claudeTty, tty } from "../fixtures/trust-composer.ts";
import { startupPasteModes } from "../helpers/startup-paste-mode.ts";
import { loginMethod, paste, start, unknown } from "./backstop-harness.ts";

test.each([
  "off",
  "on",
])("C-API-28 Claude's recorded input loop with Code Mode %s holds on login and submits once on its quiet composer", async (mode) => {
  const { session, draw, writes, statuses } = await start();
  const queued = session.sendMessage("hello");
  void queued.catch(() => {});
  const modes = startupPasteModes(`claude-2.1.341/signals/plain-turn.code-mode-${mode}`);
  await draw(`${modes}${tty(loginMethod)}`);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(statuses).not.toContain("ready");
  expect(writes()).toEqual([]);
  await draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste("hello"), "\r"]);
  await queued;
});

test.each([
  0, 10_000,
])("C-API-28 a paste-mode signal %i ms after an unfamiliar Claude prompt still needs a configured composer", async (elapsed) => {
  const { session, paint, draw, writes } = await start();
  const queued = session.sendMessage("hello");
  const settled = vi.fn();
  void queued.then(settled, settled);
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(elapsed);
  await draw(startupPasteModes("claude-2.1.341/signals/plain-turn.code-mode-off"));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(settled).not.toHaveBeenCalled();
  expect(writes()).toEqual([]);
  await paint(claudeTty(claudeComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste("hello"), "\r"]);
  await queued;
});

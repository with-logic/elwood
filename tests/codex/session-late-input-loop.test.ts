/** Terminal input-mode evidence holds queued input on unfamiliar screens before and after the
 * readiness deadline (PRD §5.3/§5.4, C-API-28, C-ATTN-11). */
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { startupPasteModes } from "../helpers/startup-paste-mode.ts";
import { folderAccess, paste, signIn, start, unknown } from "./backstop-harness.ts";

const pasteEnabled = startupPasteModes("codex-0.175.0/signals/plain-turn");

test.each([
  0, 10_000,
])("C-API-28 a paste-mode signal %i ms after an unfamiliar Codex prompt still needs a configured composer", async (elapsed) => {
  const { session, paint, draw, writes } = await start();
  const queued = session.sendMessage("hello");
  const settled = vi.fn();
  void queued.then(settled, settled);
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(elapsed);
  await draw(pasteEnabled);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(settled).not.toHaveBeenCalled();
  expect(writes()).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste("hello"), "\r"]);
  await queued;
});

test.each([
  ["sign-in", signIn],
  ["trust", folderAccess],
])("C-API-28 late loop evidence on an unfamiliar frame still waits after a %s prompt", async (_name, refusal) => {
  const { session, paint, draw, writes } = await start();
  const queued = session.sendMessage("hello");
  const settled = vi.fn();
  void queued.then(settled, settled);
  await paint(tty(refusal));
  await vi.advanceTimersByTimeAsync(10_000);
  await paint(tty(unknown));
  await draw(pasteEnabled);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(session.status).toBe("blocked");
  expect(settled).not.toHaveBeenCalled();
  expect(writes()).toEqual([]);
});

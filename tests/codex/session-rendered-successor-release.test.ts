/** Replay the two turns when the screens supply both the start and the end (PRD §7A.3). */
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

test("C-HOOK-15 a fresh successor working-to-idle edge releases the held message", async () => {
  const { session, paint, writes } = await start();
  await becomeReady(session.elwoodSessionId, session.cwd);
  const working = tty(capturedFrame("codex-0.174.0/composer/working-70"));
  const idle = codexTty(codexComposer);
  const first = session.sendPrompt("original");
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await paint(working);
  const second = session.sendPrompt("busy");
  await vi.advanceTimersByTimeAsync(150);
  await second;
  const third = session.sendMessage("queued");
  void third.catch(() => undefined);
  await paint(working);
  await paint(idle);
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("original"), "\r", paste("busy"), "\r"]);
  expect(session.status).toBe("running");
  await paint(working);
  await paint(idle);
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("original"), "\r", paste("busy"), "\r", paste("queued"), "\r"]);
  await third;
});

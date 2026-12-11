/** A delayed Stop can only release the queue for its own Codex turn (PRD §5.3). */
import { expect, test, vi } from "vitest";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";
import { ownershipHooks } from "./ownership-hooks.ts";

test("C-HOOK-15 a delayed submit echo for a rendered predecessor cannot replace its confirmed successor", async () => {
  const { session, writes, paint } = await start();
  await becomeReady(session.elwoodSessionId, session.cwd);
  const { submit, stop } = ownershipHooks(session);
  const sent = session.sendMessage("first");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  const successor = session.sendPrompt("second");
  const held = session.sendMessage("third");
  void held.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await successor;
  await submit("B", "second");
  await submit("A", "first");
  await stop("A");
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r"]);
  expect(session.status).toBe("running");
  await stop("B");
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r", paste("third"), "\r"]);
  await held;
});

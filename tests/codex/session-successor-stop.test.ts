/** A delayed Stop can only release the queue for its own Codex turn (PRD §5.3). */
import assert from "node:assert/strict";
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";
import { ownershipHooks } from "./ownership-hooks.ts";

test("C-HOOK-15 an older Stop arriving after a successor's submit hook keeps the queued message held", async () => {
  const { session, writes } = await start();
  await becomeReady(session.elwoodSessionId, session.cwd);
  const { submit, stop } = ownershipHooks(session);
  const sent = session.sendMessage("first");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  await submit("A", "first");
  const successor = session.sendPrompt("second");
  const held = session.sendMessage("third");
  void held.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await successor;
  await submit("B", "second");
  await stop("B", "foreign"); // A matching turn ID from a different session cannot release B.
  await stop("A");
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r"]);
  expect(session.status).toBe("running");
  await stop("B");
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r", paste("third"), "\r"]);
  await held;
});

test("C-HOOK-15 clearing the predecessor's dialog keeps the queue held until the successor ends", async () => {
  const { session, paint, writes } = await start();
  assert(session instanceof CodexSessionImpl);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const { submit, stop } = ownershipHooks(session);
  const first = session.sendPrompt("first");
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  const successor = session.sendPrompt("successor");
  const queued = session.sendMessage("held");
  void queued.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await successor;
  session.submitEvidence("blocking_prompt_shown");
  expect(session.status).toBe("blocked");
  session.submitEvidence("blocking_prompt_cleared", false);
  expect(session.status).toBe("running");
  expect(writes()).toEqual([paste("first"), "\r", paste("successor"), "\r"]);
  await submit("B", "successor");
  await stop("B");
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("first"), "\r", paste("successor"), "\r", paste("held"), "\r"]);
  await queued;
});

/** Replay late Stop hooks and dialog clearance around overlapping physical Codex prompts (§5.7). */
import assert from "node:assert/strict";
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";
import { ownershipHooks } from "./ownership-hooks.ts";

const working = tty(capturedFrame("codex-0.174.0/composer/working-70"));
const idle = codexTty(codexComposer);

test("C-HOOK-15 a delayed first Stop from two turns ago leaves the current physical prompt running", async () => {
  const { session, paint, writes } = await start();
  await becomeReady(session.elwoodSessionId, session.cwd);
  const { submit, stop } = ownershipHooks(session);
  await submit("A", "first");
  await paint(working);
  await paint(idle);
  await submit("B", "second");
  await stop("B");
  const current = session.sendPrompt("third");
  await vi.advanceTimersByTimeAsync(150);
  await current;
  const queued = session.sendMessage("fourth");
  void queued.catch(() => undefined);
  await stop("A");
  await vi.advanceTimersByTimeAsync(150);
  expect(session.status).toBe("running");
  expect(writes()).toEqual([paste("third"), "\r"]);
  await submit("C", "third");
  await stop("C");
  await vi.advanceTimersByTimeAsync(150);
  await queued;
  expect(writes()).toEqual([paste("third"), "\r", paste("fourth"), "\r"]);
});

test("C-HOOK-15 a predecessor dialog clearing to idle allows the successor's next complete rendered turn", async () => {
  const { session, paint, writes } = await start();
  assert(session instanceof CodexSessionImpl);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const { submit, stop } = ownershipHooks(session);
  await submit("A", "first");
  await paint(working);
  const sent = session.sendPrompt("second");
  const queued = session.sendMessage("third");
  void queued.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  session.submitEvidence("blocking_prompt_shown");
  await stop("A");
  session.submitEvidence("blocking_prompt_cleared", false);
  await vi.advanceTimersByTimeAsync(150);
  expect(session.status).toBe("running");
  expect(writes()).toEqual([paste("second"), "\r"]);
  await paint(working);
  await paint(idle);
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("second"), "\r", paste("third"), "\r"]);
  await queued;
});

test("C-HOOK-15 B's named Stop still owns completion after A's last working-to-idle repaint", async () => {
  const { session, paint, writes } = await start();
  await becomeReady(session.elwoodSessionId, session.cwd);
  const { submit, stop } = ownershipHooks(session);
  await submit("A", "first");
  await paint(working);
  const next = session.sendPrompt("second");
  const held = session.sendMessage("third");
  void held.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await next;
  await submit("B", "second");
  await paint(working);
  await paint(idle);
  await vi.advanceTimersByTimeAsync(150);
  expect(session.status).toBe("running");
  expect(writes()).toEqual([paste("second"), "\r"]);
  await stop("B");
  await vi.advanceTimersByTimeAsync(150);
  await held;
  expect(writes()).toEqual([paste("second"), "\r", paste("third"), "\r"]);
});

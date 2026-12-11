/** A predecessor's delayed native echo cannot identify a physically submitted successor. */
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";
import { ownershipHooks } from "./ownership-hooks.ts";

const working = tty(capturedFrame("codex-0.174.0/composer/working-70"));
const idle = codexTty(codexComposer);

test.each([
  "screen only",
  "confirmed by its working frame",
] as const)("C-HOOK-15 C-API-31 when A is %s, its echo and Stop preserve B's queue and warning", async (predecessor) => {
  const { session, paint, writes, warnings } = await start();
  const { submit, stop } = ownershipHooks(session);
  await becomeReady(session.elwoodSessionId, session.cwd);
  if (predecessor === "confirmed by its working frame") {
    const first = session.sendPrompt("same");
    await vi.advanceTimersByTimeAsync(150);
    await first;
  }
  await paint(working);
  const second = session.sendPrompt("same");
  const held = session.sendMessage("held");
  void held.catch(() => {});
  await vi.advanceTimersByTimeAsync(150);
  await second;

  await submit("A", "same");
  await stop("A");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(writes()).not.toContain(paste("held"));
  expect(session.status).toBe("running");
  expect(warnings.filter(({ code }) => code === "prompt_start_unconfirmed")).toHaveLength(1);

  await paint(working);
  await paint(idle);
  await paint(working);
  await paint(idle);
  await vi.advanceTimersByTimeAsync(150);
  expect(writes().slice(-2)).toEqual([paste("held"), "\r"]);
  await held;
});

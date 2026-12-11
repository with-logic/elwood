/** Codex 0.175 can echo a prompt sent from its Stop handler with the same turn ID (C-HOOK-15). */
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";
import { ownershipHooks } from "./ownership-hooks.ts";

async function enterFromStop(firstText: string, nextText: string, laterText?: string) {
  const { session, writes, warnings, paint } = await start();
  const { submit, stop } = ownershipHooks(session);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const first = session.sendPrompt(firstText);
  await vi.advanceTimersByTimeAsync(150);
  await first;
  const id = "same-root-turn";
  await submit(id, firstText);
  const handler = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const off = session.on("hook:Stop", async () => {
    off();
    const sending = session.sendPrompt(nextText);
    handler.resolve();
    await sending;
    entered.resolve();
    await release.promise;
    if (laterText) await session.sendPrompt(laterText);
    return undefined;
  });
  const original = stop(id);
  await handler.promise;
  await vi.advanceTimersByTimeAsync(250);
  await entered.promise;
  const held = session.sendMessage("held");
  void held.catch(() => {});
  return { session, paint, writes, warnings, submit, stop, id, held, original, release };
}

test("C-HOOK-15 the original Stop cannot release a successor sharing its ID, but the successor's own Stop can", async () => {
  const { writes, warnings, submit, stop, id, held, original, release } = await enterFromStop(
    "A",
    "B",
  );
  await submit(id, "B");
  release.resolve();
  await original;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(writes()).not.toContain(paste("held"));
  expect(warnings.filter((w) => w.code === "prompt_start_unconfirmed")).toHaveLength(0);
  await stop(id);
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toContain(paste("held"));
  await held;
});

test("C-HOOK-15 an unmatched A echo and Stop do not spend B's later matching echo and Stop", async () => {
  const { writes, submit, stop, id, original, release, held } = await enterFromStop("A", "B");
  release.resolve();
  await original;
  await submit(id, "A");
  await stop(id);
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).not.toContain(paste("held"));
  await submit(id, "B");
  await stop(id);
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toContain(paste("held"));
  await held;
});

test("C-HOOK-15 an identical prompt under the same Stop ID remains ambiguous", async () => {
  const { session, writes, submit, stop, id, original, release, held } = await enterFromStop(
    "A",
    "A",
  );
  const settled = vi.fn();
  void held.then(settled, settled);
  release.resolve();
  await original;
  await submit(id, "A");
  await stop(id);
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).not.toContain(paste("held"));
  expect(settled).not.toHaveBeenCalled();
  expect(session.status).toBe("running");
  await submit("distinct", "A");
  await stop("distinct");
  await vi.advanceTimersByTimeAsync(150);
  await held;
  expect(writes()).toContain(paste("held"));
});

test("C-HOOK-15 an immediate prompt outside a Stop requires a new native identity", async () => {
  const { session, writes } = await start();
  const { submit, stop } = ownershipHooks(session);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const first = session.sendPrompt("A");
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await submit("prior", "A");
  const second = session.sendPrompt("B");
  await vi.advanceTimersByTimeAsync(150);
  await second;
  const held = session.sendMessage("held");
  void held.catch(() => {});
  await submit("prior", "B");
  await stop("prior");
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).not.toContain(paste("held"));
  await submit("fresh", "B");
  await stop("fresh");
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toContain(paste("held"));
  await held;
});

test("C-HOOK-15 an open Stop loses render authority after its successor claims the same native turn ID", async () => {
  const { session, paint, writes, submit, stop, id, original, release, held } = await enterFromStop(
    "A",
    "B",
    "C",
  );
  await submit(id, "B");
  release.resolve(); // The original handler now enters C after B has claimed the shared ID.
  await vi.advanceTimersByTimeAsync(250);
  await original;
  expect(writes()).toContain(paste("C"));
  await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(150);
  expect(session.status).toBe("running");
  expect(writes()).not.toContain(paste("held"));
  await submit("C-turn", "C");
  await stop("C-turn");
  await vi.advanceTimersByTimeAsync(150);
  await held;
  expect(writes()).toContain(paste("held"));
});

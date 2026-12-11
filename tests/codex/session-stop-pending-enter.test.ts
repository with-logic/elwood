/** A predecessor's single Stop survives a successor's provisional physical Enter (C-HOOK-15/22). */
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, ptys } from "./helpers.ts";
import { ownershipHooks } from "./ownership-hooks.ts";

async function pendingSecondEnter(paintWorking = false) {
  const { session, writes, warnings, paint } = await start();
  const { submit, stop } = ownershipHooks(session);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const first = session.sendPrompt("first");
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await submit("A", "first");
  if (paintWorking) await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));

  const second = session.sendPrompt("second");
  const held = session.sendMessage("held");
  void second.catch(() => {});
  void held.catch(() => {});
  await vi.advanceTimersByTimeAsync(120);

  // Real xterm with disabled stdin delays acknowledgement until the next forwarded key.
  session.terminal.xterm.options.disableStdin = true;
  await vi.advanceTimersByTimeAsync(50);
  await stop("A");

  return { session, submit, stop, writes, warnings, paint, second, held };
}

function resumeForwarding(session: Awaited<ReturnType<typeof pendingSecondEnter>>["session"]) {
  session.terminal.xterm.options.disableStdin = false;
  session.terminal.xterm.input("x");
}

test("C-HOOK-15 a rejected Enter lets the pending Stop complete its owner", async () => {
  const { session, second, held, warnings, writes } = await pendingSecondEnter();
  expect(writes()).toEqual([paste("first"), "\r", paste("second")]);
  expect(session.status).toBe("running");
  session.on("status", ({ status }) => {
    if (status === "ready") throw new Error("ready observer failed");
  });
  ptys[0]!.failOnWrite = "x";
  resumeForwarding(session);
  await expect(second).rejects.toThrow("terminal disposed");
  await vi.advanceTimersByTimeAsync(350);
  await held;
  expect(writes().filter((write) => write === paste("held"))).toHaveLength(1);
  expect(warnings).toContainEqual(expect.objectContaining({ code: "hook_observer_failed" }));
});

test("C-HOOK-15 the older repaint keeps the pending Stop across a rejected Enter", async () => {
  const { session, paint, second, held, writes } = await pendingSecondEnter(true);
  await paint(codexTty(codexComposer));
  expect(session.status).toBe("running");
  ptys[0]!.failOnWrite = "x";
  resumeForwarding(session);
  await expect(second).rejects.toThrow("terminal disposed");
  await vi.advanceTimersByTimeAsync(350);
  await held;
  expect(writes().filter((write) => write === paste("held"))).toHaveLength(1);
});

test("C-HOOK-15 a forwarded Enter keeps ownership until its matching Stop", async () => {
  const { session, submit, stop, second, held, writes } = await pendingSecondEnter();
  resumeForwarding(session);
  await second;
  await vi.advanceTimersByTimeAsync(350);
  expect(session.status).toBe("running");
  expect(writes()).not.toContain(paste("held"));
  await submit("B", "second");
  await stop("B");
  await vi.advanceTimersByTimeAsync(350);
  await held;
  expect(writes().filter((write) => write === paste("held"))).toHaveLength(1);
});

test("C-HOOK-15 native acceptance survives failed forwarding of the successor Enter", async () => {
  const { session, submit, stop, second, held, writes } = await pendingSecondEnter();
  await submit("B", "second");
  ptys[0]!.failOnWrite = "x";
  resumeForwarding(session);
  await expect(second).rejects.toThrow("terminal disposed");
  await vi.advanceTimersByTimeAsync(350);
  expect(session.status).toBe("running");
  expect(writes()).not.toContain(paste("held"));
  await stop("B");
  await vi.advanceTimersByTimeAsync(350);
  await held;
  expect(writes().filter((write) => write === paste("held"))).toHaveLength(1);
});

test("C-HOOK-15 Stops already pending when an accepted Enter reuses A's ID cannot spend B", async () => {
  const { session, writes } = await start();
  const { submit, stop } = ownershipHooks(session);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const first = session.sendPrompt("first");
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await submit("same-id", "first");
  const started = Promise.withResolvers<void>();
  const off = session.on("hook:Stop", async () => {
    off();
    const second = session.sendPrompt("second");
    started.resolve();
    await expect(second).rejects.toThrow("terminal disposed");
    return undefined;
  });
  const original = stop("same-id");
  await started.promise;
  const held = session.sendMessage("held");
  void held.catch(() => {});
  await vi.advanceTimersByTimeAsync(120);
  session.terminal.xterm.options.disableStdin = true;
  await vi.advanceTimersByTimeAsync(50);
  await stop("same-id");
  await submit("same-id", "second");
  session.terminal.xterm.options.disableStdin = false;
  ptys[0]!.failOnWrite = "x";
  session.terminal.xterm.input("x");
  await original;
  await vi.advanceTimersByTimeAsync(350);
  expect(writes()).not.toContain(paste("held"));
  await stop("same-id");
  await vi.advanceTimersByTimeAsync(150);
  await held;
  expect(writes().slice(-2)).toEqual([paste("held"), "\r"]);
});

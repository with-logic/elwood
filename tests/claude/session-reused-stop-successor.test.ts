/** C-HOOK-24 An accepted submit can reuse an ID before the predecessor's Stop returns. */
import { afterEach, expect, test, vi } from "vitest";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(resetFakes);

test("C-HOOK-24 a delayed Stop cannot strand a same-ID successor before any rendered end", async () => {
  const h = await startPromptActivitySession();
  const promptId = "reused";
  const stop = () => h.hook({ hook_event_name: "Stop", prompt_id: promptId });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const off = h.session.on("hook:Stop", async () => {
    entered.resolve();
    await release.promise;
    return undefined;
  });
  let outgoing: Promise<unknown> | undefined;
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const first = h.session.sendMessage("first");
    await vi.advanceTimersByTimeAsync(200);
    await first;
    await h.submit("first", promptId);
    outgoing = stop();
    await entered.promise;

    const second = h.session.sendPrompt("second");
    await vi.advanceTimersByTimeAsync(200);
    await second;
    await h.submit("second", promptId);
    expect(h.pty.writes).toEqual([
      "\x1b[200~first\x1b[201~",
      "\r",
      "\x1b[200~second\x1b[201~",
      "\r",
    ]);
    off();
    release.resolve();
    await outgoing;
    expect(h.session.status).toBe("running");

    await stop();
    expect(h.session.status).toBe("ready");
  } finally {
    off();
    release.resolve();
    vi.useRealTimers();
    try {
      await outgoing;
    } finally {
      await h.session.kill();
    }
  }
});

test("C-HOOK-11 a raw native submit with a reused ID supersedes a pending Stop before its next PreToolUse", async () => {
  const h = await startPromptActivitySession();
  const promptId = "reused";
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const off = h.session.on("hook:Stop", async () => {
    entered.resolve();
    await release.promise;
    return undefined;
  });
  let stop: Promise<unknown> | undefined;
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const first = h.session.sendMessage("first");
    await vi.advanceTimersByTimeAsync(200);
    await first;
    await h.submit("first", promptId);
    stop = h.hook({ hook_event_name: "Stop", prompt_id: promptId });
    await entered.promise;
    await h.session.sendKeys("raw successor\r");
    await h.submit("raw successor", promptId);
    const beforeStop = h.session.statusDecisions().length;
    off();
    release.resolve();
    await stop;
    expect(h.session.statusDecisions().slice(beforeStop)).toEqual([]);
    expect(h.session.status).toBe("running");
    expect(h.pty.writes).toEqual(["\x1b[200~first\x1b[201~", "\r", "raw successor\r"]);
  } finally {
    off();
    release.resolve();
    await stop;
    vi.useRealTimers();
    await h.session.kill();
  }
});

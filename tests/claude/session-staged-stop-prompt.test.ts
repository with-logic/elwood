/** An owning Stop cannot wait for an already-staged ordinary paste to yield (C-HOOK-11). */
import { afterEach, expect, test, vi } from "vitest";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

const ordinary = "Check: line one.\nLine two.\nLine three.\nReply with exactly OK.";
const explicit = "Follow up after the staged message";
const paste = (body: string) => `\x1b[200~${body}\x1b[201~`;
const staged = nativeFrameOutput(
  readNativeInputFrame(
    new URL("../fixtures/claude-2.1.332/offer-closed-staged.json", import.meta.url),
  ),
);

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test("C-HOOK-11 rejects a competing Stop prompt immediately, sends the staged message once, and accepts a retry", async () => {
  const h = await startPromptActivitySession();
  const attempted = Promise.withResolvers<void>();
  const rejected = vi.fn<(error: unknown) => void>();
  const off = h.session.on("hook:Stop", async () => {
    attempted.resolve();
    await h.session.sendPrompt(explicit).catch(rejected);
    return undefined;
  });
  let stop: Promise<unknown> | undefined;
  try {
    await h.submit("first", "outgoing");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const queued = h.session.sendMessage(ordinary);
    void queued.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(30);
    expect(h.pty.writes).toEqual([paste(ordinary)]);
    h.pty.emitData(staged);
    await vi.advanceTimersByTimeAsync(25);

    stop = h.hook({ hook_event_name: "Stop", prompt_id: "outgoing", stop_hook_active: false });
    await attempted.promise;
    // Flush promise continuations without advancing the paste or Stop timers.
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(rejected).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        code: "wait_timeout",
        message: expect.stringContaining("ordinary message"),
      }),
    );
    expect(h.pty.writes).toEqual([paste(ordinary)]);
    await stop;

    await vi.advanceTimersByTimeAsync(500);
    await queued;
    expect(h.pty.writes).toEqual([paste(ordinary), "\r"]);
    await h.submit(ordinary, "ordinary");
    const painting = h.paint();
    await vi.advanceTimersByTimeAsync(25);
    await painting;
    const retry = h.session.sendPrompt(explicit);
    await vi.advanceTimersByTimeAsync(500);
    await retry;
    expect(h.pty.writes).toEqual([paste(ordinary), "\r", paste(explicit), "\r"]);
  } finally {
    off();
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(600);
    await stop;
    vi.useRealTimers();
    await h.session.teardown();
  }
});

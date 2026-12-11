/** Exercise the physical message guard through Claude's real session wiring (C-TURN-01). */
import { afterEach, expect, test, vi } from "vitest";
import { ControlQueue } from "../../src/core/control-queue/index.ts";
import { pasteSettleDelayMs } from "../../src/core/input/index.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test("C-TURN-01 the Claude session keeps a staged ordinary message while a native successor runs", async () => {
  const h = await startPromptActivitySession();
  const queue: unknown = Reflect.get(h.session, "controlQueue");
  if (!(queue instanceof ControlQueue)) throw new Error("Missing Claude control queue");
  const paste = "\x1b[200~after successor\x1b[201~";
  let successor = false;
  const write = h.pty.write.bind(h.pty);
  vi.spyOn(h.pty, "write").mockImplementation((bytes) => {
    write(bytes);
    if (bytes === paste) successor = true;
  });
  queue.captureMessageWriteGuard = () => () => !successor;
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const sending = h.session.sendMessage("after successor");
    void sending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    expect(h.pty.writes).toEqual([paste]);
    successor = false;
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    await sending;
    expect(h.pty.writes).toEqual([paste, "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

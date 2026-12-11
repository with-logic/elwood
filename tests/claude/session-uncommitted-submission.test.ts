/** Rejecting a paste before its submitting Enter cannot suspend Claude's delivery (C-API-56). */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodTerminal } from "../../src/terminal/headless.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test("C-API-56 a rejected first Enter leaves an idle Claude session able to deliver the next message", async () => {
  const h = await startPromptActivitySession();
  const terminal = Reflect.get(h.session, "automatedTerminal") as ElwoodTerminal;
  const send = terminal.sendInput.bind(terminal);
  vi.spyOn(terminal, "sendInput").mockImplementation((data) =>
    data === "\r" ? Promise.reject(new Error("Enter write rejected")) : send(data),
  );
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const rejected = expect(h.session.sendMessage("unsubmitted")).rejects.toThrow(
      "Enter write rejected",
    );
    await vi.advanceTimersByTimeAsync(1_300);
    await rejected;
    expect(h.pty.writes).not.toContain("\r");
    expect(h.session.status).toBe("ready");

    vi.restoreAllMocks();
    // Raw takeover explicitly revokes the unsuccessful paste's cleanup reservation.
    await h.session.sendKeys("\x15\x0b");
    await h.paint();
    const sent = h.session.sendMessage("next");
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(200);
    await sent;
    expect(h.pty.writes.slice(-2)).toEqual(["\x1b[200~next\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

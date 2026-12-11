/** Raw sends share a composer slot through physical Enter (PRD §5.3, C-API-19). */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { workingComposer } from "../fixtures/owned-turn/composer.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;

test("C-API-19 a working native composer takes three FIFO raw messages without submit hooks", async () => {
  const h = await startPromptActivitySession();
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    h.pty.emitData(workingComposer("claude"));
    await vi.advanceTimersByTimeAsync(100);
    expect(h.session.status).toBe("running");

    const sends = ["one", "two", "three"].map((message) => h.session.sendMessage(message));
    for (const send of sends) void send.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(600);
    expect(h.pty.writes).toEqual([paste("one"), "\r", paste("two"), "\r", paste("three"), "\r"]);
    await Promise.all(sends);
    expect(h.session.status).toBe("running");
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-API-19 raw messages preserve approval and advance after it clears without a Stop", async () => {
  const h = await startPromptActivitySession();
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    h.pty.emitData(permissionScreen);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.session.status).toBe("blocked");
    const first = h.session.sendMessage("one");
    const second = h.session.sendMessage("two");
    void first.catch(() => undefined);
    void second.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.pty.writes).toEqual([]);

    h.pty.emitData(workingComposer("claude"));
    await vi.advanceTimersByTimeAsync(500);
    expect(h.session.status).toBe("running");
    await first;
    expect(h.pty.writes).toEqual([paste("one"), "\r", paste("two"), "\r"]);
    await second;
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-API-73 a late identical hook leaves both overlapping raw receipts unconfirmed", async () => {
  const h = await startPromptActivitySession();
  const receipts: ElwoodDeliveryEvent[] = [];
  h.session.on("delivery", (event) => receipts.push(event));
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const first = h.session.sendMessage("repeat", { sendId: "one" });
    const second = h.session.sendMessage("repeat", { sendId: "two" });
    void first.catch(() => undefined);
    void second.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(350);
    await Promise.all([first, second]);
    expect(h.pty.writes).toEqual([paste("repeat"), "\r", paste("repeat"), "\r"]);

    await h.submit("repeat", "indistinguishable");
    await vi.advanceTimersByTimeAsync(0);
    expect(receipts).toMatchObject([
      { sendId: "one", outcome: "unconfirmed" },
      { sendId: "two", outcome: "unconfirmed" },
    ]);
    expect(h.pty.writes).toHaveLength(4);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

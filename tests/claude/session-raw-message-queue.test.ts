/** Raw sends share a composer slot through physical Enter (PRD §5.3, C-API-19). */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { composerClearanceTimeoutMs } from "../../src/runtime/session/raw-draft-clearance.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { emptyComposer, workingComposer } from "../fixtures/owned-turn/composer.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;

test("C-API-19 a successor cannot paste before the staged raw draft clears", async () => {
  const h = await startPromptActivitySession();
  const draft = emptyComposer("claude").replace(/❯\s+Try "[^"]+"/, "❯ predecessor");
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    h.pty.emitData(workingComposer("claude"));
    await vi.advanceTimersByTimeAsync(100);
    const first = h.session.sendMessage("predecessor");
    await vi.advanceTimersByTimeAsync(200);
    await first;
    h.pty.emitData(draft);
    await vi.advanceTimersByTimeAsync(50);
    expect(h.session.terminal.snapshot().text).toContain("❯ predecessor");

    const second = h.session.sendMessage("successor");
    void second.catch(() => undefined);
    await h.submit("predecessor", "late-native-id");
    await vi.advanceTimersByTimeAsync(300);
    expect(h.pty.writes).toEqual([paste("predecessor"), "\r"]);

    h.pty.emitData(workingComposer("claude"));
    await vi.advanceTimersByTimeAsync(250);
    await second;
    expect(h.pty.writes).toEqual([paste("predecessor"), "\r", paste("successor"), "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-API-19 a working native composer takes three FIFO raw messages without submit hooks", async () => {
  const h = await startPromptActivitySession();
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    h.pty.emitData(workingComposer("claude"));
    await vi.advanceTimersByTimeAsync(100);
    expect(h.session.status).toBe("running");

    const sends = ["one", "two", "three"].map((message) => h.session.sendMessage(message));
    for (const send of sends) void send.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(200);
    expect(h.pty.writes).toEqual([paste("one"), "\r"]);
    h.pty.emitData(workingComposer("claude"));
    await vi.advanceTimersByTimeAsync(200);
    await sends[1];
    expect(h.pty.writes).toEqual([paste("one"), "\r", paste("two"), "\r"]);
    h.pty.emitData(workingComposer("claude"));
    await vi.advanceTimersByTimeAsync(200);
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
    h.pty.emitData(workingComposer("claude"));
    await vi.advanceTimersByTimeAsync(200);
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
    await vi.advanceTimersByTimeAsync(200);
    await first;
    h.pty.emitData(workingComposer("claude"));
    await vi.advanceTimersByTimeAsync(200);
    await second;
    expect(h.pty.writes).toEqual([paste("repeat"), "\r", paste("repeat"), "\r"]);

    const third = h.session.sendMessage("third");
    void third.catch(() => undefined);
    await h.submit("repeat", "indistinguishable");
    await vi.advanceTimersByTimeAsync(200);
    expect(receipts).toMatchObject([
      { sendId: "one", outcome: "unconfirmed" },
      { sendId: "two", outcome: "unconfirmed" },
    ]);
    expect(h.pty.writes).toHaveLength(4);
    h.pty.emitData(workingComposer("claude"));
    await vi.advanceTimersByTimeAsync(200);
    await third;
    expect(h.pty.writes.slice(-2)).toEqual([paste("third"), "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-API-19 an uncleared raw draft times out before a successor can paste", async () => {
  const h = await startPromptActivitySession();
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const first = h.session.sendMessage("predecessor");
    await vi.advanceTimersByTimeAsync(200);
    await first;
    const settled = vi.fn();
    const next = h.session.sendMessage("successor").catch((error: unknown) => error);
    void next.then(settled);
    await vi.advanceTimersByTimeAsync(composerClearanceTimeoutMs - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await next).toMatchObject({ code: "wait_timeout" });
    expect(h.pty.writes).toEqual([paste("predecessor"), "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

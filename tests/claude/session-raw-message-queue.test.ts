/** Raw sends share a composer slot and advance on matching native input (PRD §5.3). */
import { afterEach, expect, test, vi } from "vitest";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { workingComposer } from "../fixtures/owned-turn/composer.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;

test("raw messages use a working native composer and wait for each matching submit", async () => {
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
    await sends[0];

    await h.submit("unrelated", "older");
    await vi.advanceTimersByTimeAsync(200);
    expect(h.pty.writes).toEqual([paste("one"), "\r"]);

    await h.submit("one", "same-native-turn");
    await vi.advanceTimersByTimeAsync(200);
    expect(h.pty.writes).toEqual([paste("one"), "\r", paste("two"), "\r"]);
    await sends[1];
    await h.submit("two", "same-native-turn");
    await vi.advanceTimersByTimeAsync(200);
    await sends[2];
    await h.submit("three", "same-native-turn");

    expect(h.pty.writes).toEqual([paste("one"), "\r", paste("two"), "\r", paste("three"), "\r"]);
    expect(h.session.status).toBe("running");
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("raw messages preserve a native approval hold, then advance without a Stop", async () => {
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
    await vi.advanceTimersByTimeAsync(300);
    expect(h.session.status).toBe("running");
    expect(h.pty.writes).toEqual([paste("one"), "\r"]);
    await first;
    await h.submit("one", "next");
    await vi.advanceTimersByTimeAsync(200);
    expect(h.pty.writes).toEqual([paste("one"), "\r", paste("two"), "\r"]);
    await second;
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("a raw send resolves after Enter while the queue waits for its confirmation deadline", async () => {
  const h = await startPromptActivitySession();
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const first = h.session.sendMessage("one");
    const second = h.session.sendMessage("two");
    void first.catch(() => undefined);
    void second.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(200);
    await first;
    expect(h.pty.writes).toEqual([paste("one"), "\r"]);

    await h.hook({
      hook_event_name: "UserPromptSubmit",
      prompt: "one",
      prompt_id: "subagent",
      agent_id: "aux",
    });
    await h.session.sendKeys("one\r");
    await h.submit("one", "typed");
    await h.hook({ hook_event_name: "Stop", prompt_id: "unrelated" });
    await vi.advanceTimersByTimeAsync(14_800);
    expect(h.pty.writes).toEqual([paste("one"), "\r", "one\r"]);
    await vi.advanceTimersByTimeAsync(350);
    expect(h.pty.writes).toEqual([paste("one"), "\r", "one\r", paste("two"), "\r"]);
    await second;
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

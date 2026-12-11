/** Preserve a staged draft across queue admissions and detached recovery (C-API-19). */
import { afterEach, expect, test, vi } from "vitest";
import { pasteNudgeDelayMs, pasteSettleDelayMs } from "../../src/core/input/index.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const staged = emptyComposer("claude").replace(/❯\s+Try "[^"]+"/, "❯ [Pasted text #1 +3 lines]");

test("C-API-19 raw dispatch preserves recovery of a preceding sendPrompt", async () => {
  const h = await startPromptActivitySession();
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const first = h.session.sendPrompt("predecessor");
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
    await first;
    h.pty.emitData(staged);
    await vi.advanceTimersByTimeAsync(50);

    const next = h.session.sendMessage("successor");
    void next.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs - 51);
    expect(h.pty.writes).toEqual([paste("predecessor"), "\r"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.pty.writes).toEqual([paste("predecessor"), "\r", "\r"]);

    h.pty.emitData(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(300);
    await next;
    expect(h.pty.writes).toEqual([paste("predecessor"), "\r", "\r", paste("successor"), "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test.each([
  "listModels",
  "setModel",
] as const)("C-API-19 %s cannot cross a raw composer-clearance wait", async (method) => {
  const h = await startPromptActivitySession();
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const first = h.session.sendMessage("predecessor");
    await vi.advanceTimersByTimeAsync(200);
    await first;
    h.pty.emitData(staged);
    await vi.advanceTimersByTimeAsync(50);
    const second = h.session.sendMessage("successor");
    void second.catch(() => undefined);
    const picker = method === "listModels" ? h.session.listModels() : h.session.setModel("haiku");
    void picker.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(200);
    expect(h.pty.writes).toEqual([paste("predecessor"), "\r"]);

    h.pty.emitData(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(300);
    await second;
    expect(h.pty.writes).toEqual([paste("predecessor"), "\r", paste("successor"), "\r"]);

    h.pty.emitData(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(300);
    expect(h.pty.writes.slice(-2)).toEqual(["/model", "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-API-19 cancelling a picker waiting for clearance still protects the next raw send", async () => {
  const h = await startPromptActivitySession();
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const first = h.session.sendMessage("predecessor");
    await vi.advanceTimersByTimeAsync(200);
    await first;
    const picker = h.session.listModels({ timeoutMs: 300 });
    const expired = expect(picker).rejects.toMatchObject({ code: "model_automation_failed" });
    const second = h.session.sendMessage("successor");
    void second.catch(() => undefined);

    await vi.advanceTimersByTimeAsync(350);
    await expired;
    expect(h.pty.writes).toEqual([paste("predecessor"), "\r"]);
    h.pty.emitData(emptyComposer("claude"));
    await vi.advanceTimersByTimeAsync(300);
    await second;
    expect(h.pty.writes).toEqual([paste("predecessor"), "\r", paste("successor"), "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

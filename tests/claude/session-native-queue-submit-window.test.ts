/** A committed Code Mode successor between paste and Enter keeps the ordinary send pending. */
import { afterEach, expect, test, vi } from "vitest";
import { pasteNudgeDelayMs, pasteSettleDelayMs } from "../../src/core/input/index.ts";
import { imageComposer } from "../fixtures/owned-turn/composer.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession, user } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  resetFakes();
});

function systemTurn(promptId: string) {
  return {
    ...user(promptId, []),
    rowSource: "harness",
    isMeta: true,
    outsideTextTurn: true,
    promptSource: "system",
    turnOrigin: "system",
    turnPromptId: promptId,
    message: { role: "user", content: [] },
  };
}

test("C-TURN-06 a self-started successor before the ordinary paste holds both writes", async () => {
  const h = await startPromptActivitySession();
  const paste = "\x1b[200~after all work\x1b[201~";
  try {
    await h.submit("old work", "old");
    const off = h.session.on("status", ({ status }) => {
      if (status !== "ready") return;
      off();
      // The native process can commit this immediately after the outgoing EOF was captured.
      // The successor is behind more bytes than one bounded write-time scan can read.
      const noise = { type: "file-history-snapshot", data: "x".repeat(256 * 1024) };
      h.append(...Array.from({ length: 17 }, () => noise), systemTurn("successor"));
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const queued = h.session.sendMessage("after all work");
    void queued.catch(() => {});
    await h.hook({ hook_event_name: "Stop", prompt_id: "old" });
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    expect(h.pty.writes).toEqual([]);
    await h.hook({ hook_event_name: "Stop", prompt_id: "successor" });
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    expect(h.pty.writes).toEqual([paste, "\r"]);
    await queued;
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-TURN-06 a self-started successor after the queued paste holds Enter until its own Stop", async () => {
  const h = await startPromptActivitySession();
  const paste = "\x1b[200~after all work\x1b[201~";
  try {
    await h.submit("old work", "old");
    const write = h.pty.write.bind(h.pty);
    vi.spyOn(h.pty, "write").mockImplementation((bytes) => {
      write(bytes);
      if (bytes !== paste) return;
      h.append(systemTurn("successor"));
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const queued = h.session.sendMessage("after all work");
    void queued.catch(() => {});
    await h.hook({ hook_event_name: "Stop", prompt_id: "old" });
    await vi.advanceTimersByTimeAsync(1);
    expect(h.pty.writes).toEqual([paste]);
    // The successor is already on disk before the paste call returns.
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    expect(h.pty.writes).toEqual([paste]);
    await h.hook({ hook_event_name: "Stop", prompt_id: "successor" });
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    expect(h.pty.writes).toEqual([paste, "\r"]);
    await queued;
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

async function sendWithoutNativeAcceptance(
  h: Awaited<ReturnType<typeof startPromptActivitySession>>,
) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const sending = h.session.sendMessage("after all work");
  void sending.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
  await sending;
}

test("C-TURN-06 a staged Claude paste can recover when no new turn started", async () => {
  const h = await startPromptActivitySession();
  try {
    await sendWithoutNativeAcceptance(h);
    h.pty.emitData(imageComposer("claude", "[Pasted text #1 +3 lines]", false, ""));
    await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs);
    expect(h.pty.writes).toEqual(["\x1b[200~after all work\x1b[201~", "\r", "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-TURN-06 a completed successor permanently retires the old paste's recovery", async () => {
  const h = await startPromptActivitySession();
  try {
    await sendWithoutNativeAcceptance(h);
    await h.hook({
      hook_event_name: "PreToolUse",
      tool_name: "Read",
      tool_input: { file_path: "README.md" },
      prompt_id: "successor",
    });
    await h.hook({ hook_event_name: "StopFailure", prompt_id: "successor" });
    expect(h.session.status).toBe("ready");
    h.pty.emitData(imageComposer("claude", "[Pasted text #1 +3 lines]", false, ""));
    await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs * 4);
    expect(h.pty.writes).toEqual(["\x1b[200~after all work\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

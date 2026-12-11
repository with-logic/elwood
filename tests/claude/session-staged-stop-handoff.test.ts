/** A Stop can await explicit input without overwriting an earlier staged message (C-HOOK-11). */
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import { composerClearKeys } from "../../src/core/input/constants.ts";
import { withStopInput } from "../../src/core/stop-input.ts";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";

const first = "Check: line one.\nLine two.\nLine three.\nReply with exactly OK.";
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const capture = readNativeInputFrame(
  new URL("../fixtures/claude-2.1.332/offer-closed-staged.json", import.meta.url),
);
const staged = nativeFrameOutput(capture);
const idle = nativeFrameOutput({
  ...capture,
  cursorX: 2,
  text: capture.text
    .replace(/\[Pasted text #1 \+3 lines\]/, "")
    .replace(/paste again to expand$/, "⏸ manual mode on · ? for shortcuts"),
});

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});
async function stageHeldMessage() {
  const { helper, cwd, facade } = createFacadeFixture("claude", {
    initialSize: { cols: 140, rows: 40 },
  });
  const live = await facade.start();
  try {
    if (!(live instanceof ClaudeSessionImpl)) throw new Error("Missing Claude session");
    const pty = helper.ptys[0];
    if (!pty) throw new Error("Missing PTY");
    await nativeHooks("claude", live, cwd, pty).ready();
    let hold = true;
    live["controlQueue"].captureMessageWriteGuard = () => (phase) => phase === "paste" || !hold;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const write = pty.write.bind(pty);
    pty.emitData(idle);
    await vi.advanceTimersByTimeAsync(100);
    await live.terminal.settled();
    vi.spyOn(pty, "write").mockImplementation((bytes) => {
      write(bytes);
      if (bytes === paste(first)) pty.emitData(staged);
      if (bytes === "\r") pty.emitData(idle);
    });
    const sending = live.sendMessage(first);
    void sending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(400);
    return {
      live,
      facade,
      pty,
      sending,
      release: () => {
        hold = false;
      },
    };
  } catch (error) {
    await facade.teardown();
    throw error;
  }
}

test("C-HOOK-11 an owning Stop prompt can precede a held staged message without losing it", async () => {
  const { live, facade, pty, sending, release } = await stageHeldMessage();
  try {
    expect(pty.writes).toEqual([paste(first)]);
    const submitted = vi.fn();
    void sending.then(submitted, () => undefined);
    const later = live.sendMessage("later ordinary message");
    void later.catch(() => undefined);
    const stop = withStopInput(
      { hookName: "Stop", session: live, ownsPromptStop: () => true },
      async () => {
        await live.sendPrompt("from Stop");
        release();
      },
    );
    void stop.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(200);
    expect(pty.writes).toEqual([paste(first), composerClearKeys]);
    pty.emitData(idle);
    await vi.advanceTimersByTimeAsync(700);
    const firstTurnWrites = [paste(first), composerClearKeys, paste("from Stop"), "\r"];
    expect(pty.writes).toEqual(firstTurnWrites);
    await stop;
    expect(submitted).not.toHaveBeenCalled();

    live.submitEvidence("hook_turn_ended");
    await vi.advanceTimersByTimeAsync(700);
    await sending;
    expect(submitted).toHaveBeenCalledOnce();
    expect(pty.writes).toEqual([...firstTurnWrites, paste(first), "\r"]);
    live.submitEvidence("hook_turn_ended");
    await vi.advanceTimersByTimeAsync(700);
    await later;
    expect(pty.writes).toEqual([
      ...firstTurnWrites,
      paste(first),
      "\r",
      paste("later ordinary message"),
      "\r",
    ]);
  } finally {
    await facade.teardown();
  }
});

test("C-HOOK-11 a Stop prompt without current ownership cannot clear or take the staged slot", async () => {
  const { live, facade, pty, sending, release } = await stageHeldMessage();
  try {
    const stop = withStopInput(
      { hookName: "Stop", session: live, ownsPromptStop: () => false },
      () => live.sendPrompt("from stale Stop"),
    );
    void stop.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(700);
    expect(pty.writes).toEqual([paste(first)]);

    release();
    await vi.advanceTimersByTimeAsync(700);
    await Promise.all([sending, stop]);
    expect(pty.writes).toEqual([paste(first), "\r", paste("from stale Stop"), "\r"]);
  } finally {
    await facade.teardown();
  }
});

test("C-HOOK-11 handoff priority expires if the Stop owner changes during cleanup", async () => {
  const { live, facade, pty, sending, release } = await stageHeldMessage();
  try {
    let current = true;
    const prompt = withStopInput(
      { hookName: "Stop", session: live, ownsPromptStop: () => current },
      () => live.sendPrompt("from expired Stop"),
    );
    void prompt.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(200);
    expect(pty.writes).toEqual([paste(first), composerClearKeys]);

    current = false;
    release();
    live.submitEvidence("hook_turn_ended");
    pty.emitData(idle);
    await vi.advanceTimersByTimeAsync(700);
    await Promise.all([sending, prompt]);
    expect(pty.writes).toEqual([
      paste(first),
      composerClearKeys,
      paste(first),
      "\r",
      paste("from expired Stop"),
      "\r",
    ]);
  } finally {
    await facade.teardown();
  }
});

test("C-HOOK-11 a Stop can retry an unconfirmed clear without losing the held message", async () => {
  const { live, facade, pty, sending, release } = await stageHeldMessage();
  try {
    const stop = withStopInput(
      { hookName: "Stop", session: live, ownsPromptStop: () => true },
      async () => {
        await live.sendPrompt("from Stop");
        release();
      },
    );
    void stop.catch(() => undefined);
    const completed = vi.fn();
    void sending.then(completed, completed);
    await vi.advanceTimersByTimeAsync(1_300);
    expect(pty.writes).toEqual([paste(first), composerClearKeys, composerClearKeys]);
    expect(completed).not.toHaveBeenCalled();

    pty.emitData(idle);
    await vi.advanceTimersByTimeAsync(700);
    await stop;
    expect(completed).not.toHaveBeenCalled();

    live.submitEvidence("hook_turn_ended");
    await vi.advanceTimersByTimeAsync(700);
    await sending;
    expect(pty.writes).toEqual([
      paste(first),
      composerClearKeys,
      composerClearKeys,
      paste("from Stop"),
      "\r",
      paste(first),
      "\r",
    ]);
  } finally {
    await facade.teardown();
  }
});

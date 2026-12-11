/** A native dialog can consume Escape while caller activity cancels a staged idle loop (C-API-56). */
import { afterEach, expect, test, vi } from "vitest";
import { claudeEmptyInputFrame } from "../../src/claude/composer/empty-input.ts";
import { createClaudeModalEscapeCapture } from "../../src/claude/composer/modal-escape.ts";
import { pasteSettleDelayMs } from "../../src/core/input/index.ts";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";

const staged = readNativeInputFrame(
  new URL("../fixtures/claude-2.1.332/offer-closed-staged.json", import.meta.url),
);
const currentPermissionScreen = nativeFrameOutput(
  readNativeInputFrame(
    new URL("../fixtures/claude-2.1.345/permission-declined/escape-target.json", import.meta.url),
  ),
);
const pill = "[Pasted text #1 +3 lines]";
const idle = nativeFrameOutput({
  ...staged,
  cursorX: 2,
  text: staged.text.replace(pill, "").replace("paste again to expand", "⏸ manual mode on"),
});
const loopText = "Check: line one.\nLine two.\nLine three.\nReply with exactly OK.";
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const esc = "\x1b";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});

async function startCoveredLoop(dialog = permissionScreen) {
  const { helper, cwd, facade } = createFacadeFixture("claude", {
    initialSize: { cols: staged.cols, rows: staged.rows },
  });
  const live = await facade.start();
  const pty = helper.ptys[0]!;
  await nativeHooks("claude", live, cwd, pty).ready();
  pty.emitData(idle);
  await live.terminal.settled();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  const loop = await live.createLoop({ mode: "idle", message: loopText });
  const due = loop.nextDueAt;
  if (due === undefined) throw new Error("Idle loop was not armed");
  await vi.advanceTimersByTimeAsync(due - Date.now() + 25);
  pty.emitData(dialog);
  await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
  return { facade, live, pty };
}

test.each([
  { keys: esc, dialog: permissionScreen },
  { keys: new Uint8Array([27]), dialog: currentPermissionScreen },
])("C-API-56 Escape ($keys) cancels an idle-loop Enter but retains its draft reservation", async ({
  keys,
  dialog,
}) => {
  const { facade, live, pty } = await startCoveredLoop(dialog);
  try {
    expect(live.status).toBe("blocked");
    expect(pty.writes).toEqual([paste(loopText)]);
    await facade.sendKeys(keys);
    await vi.advanceTimersByTimeAsync(25);
    pty.emitData(nativeFrameOutput(staged));
    await vi.advanceTimersByTimeAsync(100);
    const result = vi.fn();
    void live.sendPrompt("successor").then(result, result);
    await vi.advanceTimersByTimeAsync(1_200);
    expect(pty.writes).toEqual([paste(loopText), esc]);
    expect(result).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: "wait_timeout" }),
    );

    pty.emitData(idle);
    await vi.advanceTimersByTimeAsync(100);
    const retry = live.sendPrompt("successor");
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    await retry;
    expect(pty.writes).toEqual([paste(loopText), esc, paste("successor"), "\r"]);
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});

test("C-API-56 a second raw key revokes the reservation before a later send", async () => {
  const { facade, live, pty } = await startCoveredLoop();
  try {
    await facade.sendKeys(esc);
    pty.emitData(nativeFrameOutput(staged));
    await vi.advanceTimersByTimeAsync(100);
    expect(live.status).toBe("ready");

    // A raw key on the restored composer gives its caller normal raw-input semantics.
    live.terminal.xterm.input("x");
    const sending = live.sendPrompt("after takeover");
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    await sending;
    expect(pty.writes).toEqual([paste(loopText), esc, "x", paste("after takeover"), "\r"]);
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});

test("C-API-56 a pending native repaint cannot authorize Escape as a dismissal", async () => {
  const { facade, live, pty } = await startCoveredLoop();
  try {
    const capture = createClaudeModalEscapeCapture(live.terminal);
    expect(capture("x")).toBeUndefined();
    expect(capture(esc)?.isCleared).toBeTypeOf("function");
    pty.emitData(nativeFrameOutput(staged));
    expect(capture(esc)).toBeUndefined();
    await live.sendKeys(esc);
    await vi.advanceTimersByTimeAsync(100);
    expect(pty.writes).toEqual([paste(loopText), esc]);

    pty.emitData(idle);
    await vi.advanceTimersByTimeAsync(100);
    expect(capture(esc)).toBeUndefined();
    const sending = live.sendPrompt("after repaint");
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    await sending;
    expect(pty.writes).toEqual([paste(loopText), esc, paste("after repaint"), "\r"]);
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});

test("C-API-56 host-only empty repaint keeps the Escape cleanup reservation", async () => {
  const { facade, live, pty } = await startCoveredLoop();
  try {
    const clearance = createClaudeModalEscapeCapture(live.terminal)(esc);
    expect(clearance?.isCleared).toBeTypeOf("function");
    await facade.sendKeys(esc);
    const hostPaint = live.terminal.writeOutput(idle);
    await vi.advanceTimersByTimeAsync(100);
    await hostPaint;
    expect(claudeEmptyInputFrame(live.terminal)).toBeDefined();
    expect(clearance?.isCleared()).toBe(false);
    const held = expect(live.sendPrompt("successor")).rejects.toMatchObject({
      code: "wait_timeout",
    });
    vi.advanceTimersByTime(600_000);
    await vi.advanceTimersByTimeAsync(100);
    await held;
    expect(pty.writes).toEqual([paste(loopText), esc]);

    pty.emitData(idle);
    await vi.advanceTimersByTimeAsync(100);
    expect(clearance?.isCleared()).toBe(true);
    const retry = live.sendPrompt("successor");
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    await retry;
    expect(pty.writes).toEqual([paste(loopText), esc, paste("successor"), "\r"]);
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});

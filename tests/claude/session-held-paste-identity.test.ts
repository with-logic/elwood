/** Replay the native staged composer after dialog dismissal (C-ATTN-09, C-API-56). */
import { afterEach, expect, test, vi } from "vitest";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";

const staged = readNativeInputFrame(
  new URL("../fixtures/claude-2.1.332/offer-closed-staged.json", import.meta.url),
);
const prompt = "Check: line one.\nLine two.\nLine three.\nReply with exactly OK.";
const paste = `\x1b[200~${prompt}\x1b[201~`;
const pill = "[Pasted text #1 +3 lines]";
const idle = nativeFrameOutput({
  ...staged,
  cursorX: 2,
  text: staged.text.replace(pill, "").replace("paste again to expand", "⏸ manual mode on"),
});
const replacement = nativeFrameOutput({
  ...staged,
  text: staged.text.replace(pill, "[Pasted text #2 +3 lines]"),
});
const esc = "\x1b";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});

async function coveredPaste(showDraft = true, dialog = permissionScreen) {
  const { helper, cwd, facade } = createFacadeFixture("claude", {
    initialSize: { cols: staged.cols, rows: staged.rows },
  });
  const live = await facade.start();
  const pty = helper.ptys[0];
  if (!pty) throw new Error("Missing Claude test PTY");
  const hooks = nativeHooks("claude", live, cwd, pty);
  await hooks.ready();
  pty.emitData(idle);
  await live.terminal.settled();
  const write = pty.write.bind(pty);
  vi.spyOn(pty, "write").mockImplementation((data) => {
    write(data);
    if (data !== paste) return;
    if (showDraft) {
      pty.emitData(nativeFrameOutput(staged));
      void live.terminal.settled().then(() => pty.emitData(dialog));
    } else pty.emitData(dialog);
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const sending = live.sendMessage(prompt).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(300);
  return { facade, live, pty, hooks, sending };
}

test("C-ATTN-09 Escape from a verified dialog releases the unchanged paste", async () => {
  const h = await coveredPaste();
  try {
    expect(h.pty.writes).toEqual([paste]);
    await h.live.terminal.sendInput(new Uint8Array([27]));
    h.pty.emitData(nativeFrameOutput(staged));
    await vi.advanceTimersByTimeAsync(500);
    expect(await h.sending).toBeUndefined();
    expect(h.pty.writes).toEqual([paste, esc, "\r"]);
  } finally {
    vi.useRealTimers();
    await h.facade.teardown();
  }
});

test.each([
  { title: "same-length replacement pill", frame: replacement },
  {
    title: "replacement text",
    frame: nativeFrameOutput({
      ...staged,
      cursorX: 18,
      text: staged.text.replace(pill, "replacement text"),
    }),
  },
])("C-API-56 $title after modal Escape rejects the held Enter", async ({ frame }) => {
  const h = await coveredPaste();
  try {
    await h.facade.sendKeys(esc);
    h.pty.emitData(frame);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(h.pty.writes).toEqual([paste, esc]);
    expect(await h.sending).toMatchObject({ code: "wait_timeout" });
  } finally {
    vi.useRealTimers();
    await h.facade.teardown();
  }
});

test("C-API-56 raw composer input cannot submit a replacement after the dialog closes", async () => {
  const h = await coveredPaste();
  try {
    h.pty.emitData(nativeFrameOutput(staged));
    await vi.advanceTimersByTimeAsync(25);
    await h.live.terminal.sendInput(new Uint8Array([120]));
    h.pty.emitData(replacement);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(h.pty.writes).toEqual([paste, "x"]);
    expect(await h.sending).toMatchObject({ code: "wait_timeout" });
  } finally {
    vi.useRealTimers();
    await h.facade.teardown();
  }
});

test("C-API-56 a first opaque pill after dismissal cannot identify the original draft", async () => {
  const h = await coveredPaste(false);
  try {
    await h.facade.sendKeys(esc);
    h.pty.emitData(nativeFrameOutput(staged));
    await vi.advanceTimersByTimeAsync(1_100);
    expect(h.pty.writes).toEqual([paste, esc]);
    expect(await h.sending).toMatchObject({ code: "wait_timeout" });
  } finally {
    vi.useRealTimers();
    await h.facade.teardown();
  }
});

test("C-API-56 a queued native modal closure revokes stale Escape authority", async () => {
  const h = await coveredPaste();
  try {
    h.pty.emitData(nativeFrameOutput(staged));
    // Send raw Escape before the queued composer repaint is rendered in xterm.
    h.live.terminal.xterm.input(esc);
    await vi.advanceTimersByTimeAsync(500);
    expect(h.pty.writes).toEqual([paste, esc]);
    expect(await h.sending).toMatchObject({
      code: "wait_timeout",
      message: expect.stringContaining("Caller input"),
    });
  } finally {
    vi.useRealTimers();
    await h.facade.teardown();
  }
});

test("C-API-56 a replaced native draft gets no Enter or clear keys on dialog clearance", async () => {
  const h = await coveredPaste();
  try {
    h.pty.emitData(replacement);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(h.pty.writes).toEqual([paste]);
    expect(await h.sending).toMatchObject({ code: "wait_timeout" });
  } finally {
    vi.useRealTimers();
    await h.facade.teardown();
  }
});

test("C-API-56 a modal without verified Escape focus does not preserve its held paste", async () => {
  const unverifiedFocus = permissionScreen.replace("\x1b[34;4H", "\x1b[38;3H");
  const h = await coveredPaste(true, unverifiedFocus);
  try {
    await h.facade.sendKeys(esc);
    h.pty.emitData(nativeFrameOutput(staged));
    await vi.advanceTimersByTimeAsync(500);
    expect(h.pty.writes).toEqual([paste, esc]);
    expect(await h.sending).toMatchObject({
      code: "wait_timeout",
      message: expect.stringContaining("Caller input"),
    });
  } finally {
    vi.useRealTimers();
    await h.facade.teardown();
  }
});

test("C-API-56 a late hook for an earlier prompt leaves the original staged paste", async () => {
  const h = await coveredPaste();
  try {
    await h.hooks.submit("previous-turn", "a previous prompt");
    h.pty.emitData(nativeFrameOutput(staged));
    await vi.advanceTimersByTimeAsync(1_100);
    expect(h.pty.writes).toEqual([paste, "\r"]);
    expect(await h.sending).toBeUndefined();
  } finally {
    vi.useRealTimers();
    await h.facade.teardown();
  }
});

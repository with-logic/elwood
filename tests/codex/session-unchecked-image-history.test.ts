/** C-API-44/80. Verify an image paste beside old history after Codex resume. */
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { codexImageHistory } from "../fixtures/image-history.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { paintSettled } from "../helpers/paint-settled.ts";
import { resetFakes } from "./helpers.ts";
import { startCodexPromptSession } from "./session-prompt-fixture.ts";

let board = "prior";
vi.mock(import("../../src/codex/images/clipboard.ts"), async (original) => {
  const clipboard = await original();
  return {
    ...clipboard,
    clipboardImageSupported: () => true,
    snapshotClipboardText: async () => board,
    setClipboardImage: (path) => {
      board = path;
      return Promise.resolve();
    },
    restoreClipboardText: (prior) => {
      board = prior;
      return Promise.resolve(true);
    },
  } satisfies typeof clipboard;
});

const path = fileURLToPath(new URL("../fixtures/sample.png", import.meta.url));
const { idle, history, frame: baseFrame, initialSize } = codexImageHistory();
const frame = (text: string, cursorX = 2) => nativeFrameOutput({ ...baseFrame, text, cursorX });
const besideHistory = frame(history.replace("Ask Codex to do anything", "[Image #1]"), 12);

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
  board = "prior";
});

test("C-API-80 an unchanged history chip cannot release a resumed caption", async () => {
  const { session, pty } = await startCodexPromptSession({
    resumed: true,
    version: "0.174.0",
    initialSize,
    composerFrameOutput: frame(idle),
  });
  vi.useFakeTimers();
  await paintSettled(pty, session, frame(history));
  const controller = new AbortController();
  const send = session.sendPrompt("caption", {
    signal: controller.signal,
    images: [{ path }],
    sendId: "image",
    inputTarget: "unchecked",
  });
  const settled = send.catch(() => undefined);
  try {
    await vi.waitFor(() => expect(pty.writes).toEqual(["\x16"]), { timeout: 5000 });
    expect(board).toBe(path);
    // Give the initial settle and at least one confirmation poll time to see static history.
    const historyOnlyMs = 500;
    await vi.advanceTimersByTimeAsync(historyOnlyMs);
    expect(pty.writes).toEqual(["\x16"]);
    await paintSettled(pty, session, besideHistory);
    // Surface image_attach_failed if the chip is missed, including the cleanup wait.
    await vi.advanceTimersByTimeAsync(12_000);
    await send;
    expect(board).toBe("prior");
    expect(pty.writes).toEqual(["\x16", "\x1b[200~caption\x1b[201~", "\r"]);
  } finally {
    controller.abort();
    await vi.advanceTimersByTimeAsync(1_500);
    await settled;
  }
});

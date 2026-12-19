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
const { idle, history, frame: capture, initialSize } = codexImageHistory();
const frame = (text: string, cursorX = 2) => nativeFrameOutput({ ...capture, text, cursorX });
const besideHistory = frame(history.replace("Ask Codex to do anything", "[Image #1]"), 12);

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
  board = "prior";
});

test("C-API-80 a new composer chip beside history releases the caption after resume", async () => {
  const { session, pty } = await startCodexPromptSession({
    resumed: true,
    version: "0.174.0",
    initialSize,
    composerFrameOutput: frame(idle),
  });
  vi.useFakeTimers();
  await paintSettled(pty, session, frame(history));
  const send = session.sendPrompt("caption", {
    images: [{ path }],
    sendId: "image",
    inputTarget: "unchecked",
  });
  void send.catch(() => undefined);
  await vi.waitFor(() => expect(pty.writes).toEqual(["\x16"]), { timeout: 5000 });
  expect(board).toBe(path);
  await vi.advanceTimersByTimeAsync(500);
  expect(pty.writes).toEqual(["\x16"]);
  await paintSettled(pty, session, besideHistory);
  await vi.advanceTimersByTimeAsync(500);
  await send;
  expect(board).toBe("prior");
  expect(pty.writes).toEqual(["\x16", "\x1b[200~caption\x1b[201~", "\r"]);
});

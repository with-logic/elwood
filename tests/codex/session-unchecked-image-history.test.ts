/** C-API-44/80. Unchecked prompts still require an image chip in the native composer. */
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
const { idle, history, historyChipRow, frame: baseFrame, initialSize } = codexImageHistory();
const frame = (text: string, cursorX = 2, cursorY = baseFrame.cursorY) =>
  nativeFrameOutput({ ...baseFrame, text, cursorX, cursorY });
const unknown = frame(history, 12, historyChipRow);
const live = idle.replace("Ask Codex to do anything", "[Image #1]");
const besideHistory = frame(history.replace("Ask Codex to do anything", "[Image #1]"), 12);
const two = live.replace("[Image #1]", "[Image #1] [Image #2]");

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
  board = "prior";
});

const masked = { baselineSource: "visible", maxComposerChips: 1 };
const unfamiliar = { baselineSource: "visible", maxComposerChips: 0 };
const unchanged = { baselineSource: "composer", maxComposerChips: 0 };
test.each([
  ["history chip without confirmed cleanup", frame(idle), frame(history), unchanged, false],
  ["history chip with confirmed cleanup", frame(idle), frame(history), unchanged, true],
  ["unrecognized through timeout", frame(idle), unknown, { ...unchanged, maxComposerChips: null }],
  ["unknown target then history", frame("Unrecognized"), frame(history), unfamiliar],
  ["cursor on history at paste", unknown, frame(live, 12), masked],
  ["one visible marker cannot prove a new live chip", unknown, besideHistory, masked],
  ["verified empty composer gains a chip beside history", frame(history), besideHistory, undefined],
  ["two chips over one visible marker", unknown, frame(two, 23), undefined],
  ["same verified chip", frame(live, 12), frame(live, 12), { ...unchanged, maxComposerChips: 1 }],
  ["new composer chip with old history removed", frame(history), frame(live, 12), undefined],
] as const)("C-API-80 unchecked image after Codex resume: %s", async (_, before, repaint, failure, cleared?: boolean) => {
  const { session, pty } = await startCodexPromptSession({
    resumed: true,
    version: "0.174.0",
    initialSize,
    composerFrameOutput: frame(idle),
  });
  vi.useFakeTimers();
  await paintSettled(pty, session, before);
  const receipts = vi.fn();
  session.on("delivery", receipts);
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
    // Give the initial settle and at least one confirmation poll time before and after repaint.
    const confirmationObservationMs = 500;
    if (!failure) await vi.advanceTimersByTimeAsync(confirmationObservationMs);
    expect(pty.writes).toEqual(["\x16"]);
    await paintSettled(pty, session, repaint);
    await vi.advanceTimersByTimeAsync(confirmationObservationMs);
    if (failure) {
      expect(pty.writes).toEqual(["\x16"]);
      expect(board).toBe(path);
      if (failure.maxComposerChips !== null) await paintSettled(pty, session, frame(idle));
    }
    if (cleared) {
      await vi.advanceTimersByTimeAsync(9_900);
      expect(pty.writes).toEqual(["\x16", "\x15\x0b"]);
      await paintSettled(pty, session, frame(idle));
      await vi.advanceTimersByTimeAsync(2_100);
    } else await vi.advanceTimersByTimeAsync(12_000);
    expect(board).toBe("prior");
    if (failure) {
      const cleanup = failure.maxComposerChips === null ? [] : ["\x15\x0b"];
      expect(pty.writes).toEqual(["\x16", ...cleanup]);
      await expect(send).rejects.toMatchObject({
        code: "image_attach_failed",
        details: failure,
      });
      expect(receipts).not.toHaveBeenCalled();
      if (cleared !== undefined) {
        const next = session.sendPrompt("next", { inputTarget: "unchecked", sendId: "next" });
        void next.catch(() => undefined);
        await vi.advanceTimersByTimeAsync(1_500);
        if (cleared) {
          await next;
          expect(pty.writes).toEqual(["\x16", ...cleanup, "\x1b[200~next\x1b[201~", "\r"]);
        } else {
          await expect(next).rejects.toMatchObject({
            code: "wait_timeout",
            details: { dispatchStage: "none" },
          });
          expect(pty.writes).toEqual(["\x16", ...cleanup, ...cleanup]);
          expect(receipts).not.toHaveBeenCalled();
        }
      }
    } else {
      await send;
      expect(pty.writes).toEqual(["\x16", "\x1b[200~caption\x1b[201~", "\r"]);
    }
  } finally {
    controller.abort();
    await vi.advanceTimersByTimeAsync(1_500);
    await settled;
  }
});

/** Guard native writes with settled, fresh terminal evidence (PRD §4). */
import {
  captureNativePaintGeneration,
  captureRenderProgress,
  settledCursorVisible,
  settledLiveSnapshot,
  subscribeRender,
} from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { RenderWakeup } from "../input/render-wakeup.ts";
import { untilQuestionAbort } from "./abort.ts";
import { questionCursorProvenance } from "./cursor-provenance.ts";
import { questionAnswerFailed } from "./errors.ts";
import type { QuestionFrame, QuestionIo, QuestionWriteEffect } from "./io.ts";
import type { QuestionRegistry } from "./registry.ts";
import type { ElwoodQuestionRequest } from "./types.ts";

type WriteObserver = {
  readonly started: (
    effect: QuestionWriteEffect | undefined,
    hasFreshOpeningPaint?: () => boolean,
  ) => void;
  readonly settled: () => void;
  readonly failed: () => void;
};

export function readQuestionFrame(terminal: ElwoodTerminal): QuestionFrame | undefined {
  const frame = settledLiveSnapshot(terminal);
  return (
    frame && {
      ...frame,
      cursorRow: frame.cursorY,
      cursorVisible: settledCursorVisible(terminal.xterm),
      ...questionCursorProvenance(terminal, frame),
    }
  );
}

export function questionInput(
  terminal: ElwoodTerminal,
  registry: QuestionRegistry,
  request: ElwoodQuestionRequest,
  signal: AbortSignal,
  assertLive: () => void,
  observer: WriteObserver,
): QuestionIo {
  let hasOutputSinceWrite: (() => boolean) | undefined;
  const assertActive = () => {
    assertLive();
    if (signal.aborted) throw questionAnswerFailed();
  };
  const assertOwned = () => {
    assertActive();
    if (registry.get(request.id) !== request) throw questionAnswerFailed();
  };
  const io: QuestionIo = {
    signal,
    frame: () => readQuestionFrame(terminal),
    wait: async (test) => {
      const wakeup = new RenderWakeup((listener) => {
        const offRender = subscribeRender(terminal, listener);
        const resize = terminal.xterm.onResize(listener);
        return () => {
          offRender();
          resize.dispose();
        };
      });
      try {
        for (;;) {
          wakeup.consume();
          assertActive();
          const frame = readQuestionFrame(terminal);
          const postWriteProgressSatisfied = !hasOutputSinceWrite || hasOutputSinceWrite();
          if (frame && postWriteProgressSatisfied && test(frame)) return frame;
          assertActive();
          await wakeup.wait(signal);
        }
      } finally {
        wakeup.dispose();
      }
    },
    write: async (input, matchesBeforeWrite, onDispatch, effect) => {
      assertOwned();
      let frame = readQuestionFrame(terminal);
      if (!frame) {
        await io.wait(() => true);
        assertOwned();
        frame = readQuestionFrame(terminal);
      }
      if (!(frame && matchesBeforeWrite(frame))) throw questionAnswerFailed();
      assertOwned();
      let hasFreshOpeningPaint: (() => boolean) | undefined;
      if (effect === "opens") {
        const nativePaint = captureNativePaintGeneration(terminal);
        hasFreshOpeningPaint = () => nativePaint() !== undefined;
        hasOutputSinceWrite = hasFreshOpeningPaint;
      } else {
        hasOutputSinceWrite = captureRenderProgress(terminal);
      }
      observer.started(effect, hasFreshOpeningPaint);
      try {
        const send = async () => {
          try {
            onDispatch?.();
            await terminal.sendInput(input);
          } finally {
            observer.settled();
          }
        };
        await untilQuestionAbort(send(), signal);
      } catch {
        observer.failed();
        throw questionAnswerFailed();
      }
      assertActive();
    },
  };
  return io;
}

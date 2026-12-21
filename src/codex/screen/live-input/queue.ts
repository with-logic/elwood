/** Select the submission key only after a completed paint proves ownership of the draft. */
import type { NativePromptQueue } from "../../../core/input/paste-guard.ts";
import type { FrameFactReader } from "../../../core/screen-facts.ts";
import {
  captureNativePaintGeneration,
  ptyDrawnCols,
  settledPtySnapshot,
  subscribeRender,
} from "../../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../../terminal/headless.ts";
import { hasQueuedMessages } from "../../questions/native-pending.ts";
import { liveQueueShortcut } from "./composer.ts";
import { prepareExplicitDraft } from "./explicit-draft.ts";
import { matchesRenderedDraft } from "./multiline.ts";

export function preparePromptQueue(
  terminal: ElwoodTerminal,
  payload: string,
  readFacts: FrameFactReader,
  readDraft: () => string | undefined,
  empty: () => object | undefined,
): NativePromptQueue | undefined {
  const paint = prepareExplicitDraft(terminal, payload, readFacts, readDraft, empty);
  if (!paint) return undefined;
  let edited: { readonly rows: string[]; readonly cols: number } | undefined;
  const queue: NativePromptQueue = {
    stillVisible: paint.stillVisible,
    cleared: paint.cleared,
    observeCallerDraft: () => {
      if (!queue.callerInput?.aborted || paint.fresh() === undefined) return;
      const draft = readDraft();
      if (draft) edited = { rows: draft.split("\n"), cols: ptyDrawnCols(terminal) };
    },
    matchesEditedPrompt: (text) =>
      edited !== undefined && matchesRenderedDraft(edited.rows, text, edited.cols),
    submissionKey: () => {
      const current = settledPtySnapshot(terminal);
      if (!(current && paint.stillVisible())) return undefined;
      return liveQueueShortcut(current.lines, current.cursorY) ? "\t" : "\r";
    },
    watchNativePending: () => {
      const fresh = captureNativePaintGeneration(terminal);
      let appeared = false;
      const observe = () => {
        if (appeared || fresh() === undefined) return;
        const frame = settledPtySnapshot(terminal);
        if (frame) appeared = hasQueuedMessages(frame.lines.slice(0, frame.cursorY));
      };
      const stop = subscribeRender(terminal, observe);
      return {
        appeared: () => {
          observe();
          return appeared;
        },
        stop,
      };
    },
  };
  return queue;
}

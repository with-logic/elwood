/** Prove the draft from a completed native paint before selecting Codex's queue shortcut. */
import type { NativePromptQueue } from "../../../core/input/paste-guard.ts";
import type { FrameFactReader } from "../../../core/screen-facts.ts";
import {
  captureNativePaintGeneration,
  ptyDrawnCols,
  settledPtySnapshot,
} from "../../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../../terminal/headless.ts";
import { liveQueueShortcut } from "./composer.ts";
import { matchesRenderedDraft } from "./multiline.ts";

export function preparePromptQueue(
  terminal: ElwoodTerminal,
  payload: string,
  readFacts: FrameFactReader,
  readDraft: () => string | undefined,
  empty: () => object | undefined,
): NativePromptQueue | undefined {
  const frame = settledPtySnapshot(terminal);
  if (!(frame && empty())) return undefined;
  if (!readFacts({ text: frame.text, title: terminal.title }).facts.working_visible)
    return undefined;
  const fresh = captureNativePaintGeneration(terminal);
  // Codex counts Unicode scalar values when it replaces a large paste with a chip.
  let length = 0;
  for (const _ of payload.replace(/\r\n?/g, "\n")) length++;
  const marker = length > 1_000 ? `[Pasted Content ${length} chars]` : undefined;
  const stillVisible = () => {
    if (fresh() === undefined) return false;
    const draft = readDraft();
    return (
      draft !== undefined &&
      ((marker !== undefined && draft.slice(2) === marker) ||
        matchesRenderedDraft(draft.split("\n"), payload, ptyDrawnCols(terminal)))
    );
  };
  let edited: { readonly rows: string[]; readonly cols: number } | undefined;
  const queue: NativePromptQueue = {
    stillVisible,
    observeCallerDraft: () => {
      if (!queue.callerInput?.aborted || fresh() === undefined) return;
      const draft = readDraft();
      if (draft) edited = { rows: draft.split("\n"), cols: ptyDrawnCols(terminal) };
    },
    matchesEditedPrompt: (text) =>
      edited !== undefined && matchesRenderedDraft(edited.rows, text, edited.cols),
    cleared: () => fresh() !== undefined && Boolean(empty()),
    submissionKey: () => {
      const current = settledPtySnapshot(terminal);
      if (!current) return undefined;
      if (!liveQueueShortcut(current.lines, current.cursorY)) return "\r";
      return stillVisible() ? "\t" : undefined;
    },
  };
  return queue;
}

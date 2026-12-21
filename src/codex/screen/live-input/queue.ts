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
import { renderCursorOf } from "../../../terminal/render-cursor.ts";
import { onBeforeRepaintBoundary } from "../../../terminal/repaint-boundaries.ts";
import {
  nativePendingPanelFragment,
  nativePendingPanelIdentity,
} from "../../questions/native-pending.ts";
import { composerRowStart } from "../clearance.ts";
import { codexWorkingScreen } from "../working.ts";
import { liveQueueShortcut } from "./composer.ts";
import { isPasteLabel, prepareExplicitDraft } from "./explicit-draft.ts";
import { liveInputFooter } from "./footer.ts";
import { matchesRenderedDraft } from "./multiline.ts";

/** Read from the footer back to the latest Working row, excluding older transcript rows. */
function workingRows(terminal: ElwoodTerminal) {
  const buffer = terminal.xterm.buffer.active;
  const height = Math.min(terminal.size.rows, buffer.length - buffer.baseY);
  const rows: string[] = [];
  for (let y = height - 1; y >= 0; y--) {
    const row = buffer.getLine(buffer.baseY + y)!.translateToString(true);
    rows.push(row);
    if (codexWorkingScreen.test(row)) break;
  }
  return { rows: rows.reverse(), firstRow: height - rows.length };
}

/** Revoke across redraws, including complete repaints coalesced in one PTY write. */
function watchNativePending(terminal: ElwoodTerminal) {
  const { xterm } = terminal;
  const fresh = captureNativePaintGeneration(terminal);
  // preparePromptQueue already proved this is a tracked native viewport.
  const sameViewport = renderCursorOf(xterm)!.nativeEvidence.captureViewportFence();
  let priorPanel = nativePendingPanelIdentity(workingRows(terminal).rows);
  let sawPanel = priorPanel !== undefined;
  let appeared = false;
  const inspect = () => {
    if (appeared || !sameViewport()) return;
    const { rows, firstRow } = workingRows(terminal);
    const panel = nativePendingPanelIdentity(rows);
    sawPanel ||= panel !== undefined;
    appeared = panel !== undefined && panel !== priorPanel;
    if (panel !== undefined || priorPanel === undefined) return;
    // A partial erase can leave isolated header or item rows. Retire the old
    // identity only once those rows are gone and the composer and footer are intact.
    // Codex can park its caret above both during a native repaint.
    const composer = rows.findLastIndex((row) => composerRowStart.test(row));
    const cursor = xterm.buffer.active.cursorY - firstRow;
    if (
      composer >= 0 &&
      !nativePendingPanelFragment(rows.slice(0, composer)) &&
      liveInputFooter(
        rows.slice(Math.max(composer, cursor) + 1),
        terminal.size.cols,
        true,
        terminal.title,
      )
    )
      priorPanel = undefined;
  };
  // Historical evidence can revoke a retry while newer received output waits
  // to draw. The dispatch path still requires a settled, owned draft.
  const stop = subscribeRender(terminal, () => {
    if (!xterm.modes.synchronizedOutputMode && fresh() !== undefined) inspect();
  });
  const stopBoundaries = onBeforeRepaintBoundary(xterm, (boundary) => {
    if (boundary === "end-sync" || !xterm.modes.synchronizedOutputMode) inspect();
  });
  return {
    revoked: () => appeared || !sameViewport(),
    sawPanel: () => sawPanel,
    stop: () => {
      stop();
      stopBoundaries();
    },
  };
}

export function preparePromptQueue(
  terminal: ElwoodTerminal,
  payload: string,
  readFacts: FrameFactReader,
  readDraft: () => string | undefined,
  empty: () => object | undefined,
  matchesIdleDraft: () => boolean,
): NativePromptQueue | undefined {
  const paint = prepareExplicitDraft(terminal, payload, readFacts, readDraft, empty);
  if (!paint) return undefined;
  let edited: { readonly rows: string[]; readonly cols: number } | undefined;
  const queue: NativePromptQueue = {
    stillVisible: paint.stillVisible,
    matchesIdleDraft: () => !isPasteLabel(payload) && matchesIdleDraft(),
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
    watchNativePending: () => watchNativePending(terminal),
  };
  return queue;
}

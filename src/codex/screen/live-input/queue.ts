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
import { bufferRows } from "../../../terminal/snapshot.ts";
import { nativePendingPanelIdentity } from "../../questions/native-pending.ts";
import { composerRowStart } from "../clearance.ts";
import { liveQueueShortcut } from "./composer.ts";
import { prepareExplicitDraft } from "./explicit-draft.ts";
import { liveInputFooter } from "./footer.ts";
import { matchesRenderedDraft } from "./multiline.ts";

const synchronizedOutputMode = 2026;

/** Revoke across redraws, including complete repaints coalesced in one PTY write. */
function watchNativePending(terminal: ElwoodTerminal) {
  const { xterm } = terminal;
  const fresh = captureNativePaintGeneration(terminal);
  // preparePromptQueue already proved this is a tracked native viewport.
  const sameViewport = renderCursorOf(xterm)!.nativeEvidence.captureViewportFence();
  const visibleRows = () =>
    bufferRows(xterm, { firstRow: xterm.buffer.active.baseY, rowCount: terminal.size.rows });
  let priorPanel = nativePendingPanelIdentity(visibleRows());
  let appeared = false;
  const inspect = () => {
    if (appeared || !sameViewport()) return;
    const rows = visibleRows();
    const panel = nativePendingPanelIdentity(rows);
    appeared = panel !== undefined && panel !== priorPanel;
    if (panel !== undefined || priorPanel === undefined) return;
    // The region can look absent mid-erase. Retire the old identity only
    // once the caret region and native footer show a redrawn composer.
    const { cursorY } = xterm.buffer.active;
    const composer = rows.slice(0, cursorY + 1).some((row) => composerRowStart.test(row));
    if (
      composer &&
      liveInputFooter(rows.slice(cursorY + 1), terminal.size.cols, true, terminal.title)
    )
      priorPanel = undefined;
  };
  // Historical evidence can revoke a retry while newer received output waits
  // to draw. The dispatch path still requires a settled, owned draft.
  const stop = subscribeRender(terminal, () => {
    if (!xterm.modes.synchronizedOutputMode && fresh() !== undefined) inspect();
  });
  const erase = xterm.parser.registerCsiHandler({ final: "J" }, () => {
    if (!xterm.modes.synchronizedOutputMode) inspect();
    return false;
  });
  const endSync = xterm.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
    if (params.includes(synchronizedOutputMode)) inspect();
    return false;
  });
  return {
    revoked: () => appeared || !sameViewport(),
    stop: () => {
      stop();
      erase.dispose();
      endSync.dispose();
    },
  };
}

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
    watchNativePending: () => watchNativePending(terminal),
  };
  return queue;
}

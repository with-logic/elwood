/** Select the submission key only after a completed paint proves ownership of the draft. */
import type { NativePromptQueue } from "../../../core/input/paste-guard.ts";
import { digestPrompt } from "../../../core/input/prompt-digest.ts";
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
import { queuedPanelHeader } from "../../questions/chrome.ts";
import {
  nativePendingPanelFragment,
  nativePendingPanelRows,
  queuedMessageList,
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

/** Keep order and item boundaries, so draining older rows cannot hide a new entry. */
function pendingItems(rows: readonly string[], cols: number): string[] {
  const items: string[][] = [];
  for (const list of [nativePendingPanelRows(rows), queuedMessageList(rows, cols)?.rows]) {
    for (const row of list ?? []) {
      if (row.startsWith("  ↳ ")) items.push([row.trimEnd()]);
      else if (row.trim() && items.length) items.at(-1)!.push(row.trimEnd());
    }
  }
  return items.map((item) => digestPrompt(item.join("\n")));
}

function hasPendingFragment(rows: readonly string[]): boolean {
  return nativePendingPanelFragment(rows) || rows.includes(queuedPanelHeader);
}

/** Revoke across redraws, including complete repaints coalesced in one PTY write. */
function watchNativePending(terminal: ElwoodTerminal) {
  const { xterm } = terminal;
  const fresh = captureNativePaintGeneration(terminal);
  // preparePromptQueue already proved this is a tracked native viewport.
  const sameViewport = renderCursorOf(xterm)!.nativeEvidence.captureViewportFence();
  const items = (rows: readonly string[]) => pendingItems(rows, terminal.size.cols);
  let older = items(workingRows(terminal).rows);
  let priorPanel = older.length ? older.join("/") : undefined;
  let sawPanel = priorPanel !== undefined;
  let appeared = false;
  let added = false;
  const inspect = () => {
    if (added || !sameViewport()) return;
    const { rows, firstRow } = workingRows(terminal);
    const visible = items(rows);
    const panel = visible.length ? visible.join("/") : undefined;
    sawPanel ||= panel !== undefined;
    appeared ||= panel !== undefined && panel !== priorPanel;
    let matched = -1;
    added = visible.some((item) => {
      matched = older.indexOf(item, matched + 1);
      return matched < 0;
    });
    if (added || (!panel && priorPanel === undefined)) return;
    // Only a bounded composer can retire older items. Codex can park its
    // caret above that composer during a native repaint.
    const composer = rows.findLastIndex((row) => composerRowStart.test(row));
    const cursor = xterm.buffer.active.cursorY - firstRow;
    if (
      composer >= 0 &&
      (panel || !hasPendingFragment(rows.slice(0, composer))) &&
      liveInputFooter(
        rows.slice(Math.max(composer, cursor) + 1),
        terminal.size.cols,
        true,
        terminal.title,
      )
    ) {
      older = visible;
      if (!panel) priorPanel = undefined;
    }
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
    addedItems: () => added || !sameViewport(),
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

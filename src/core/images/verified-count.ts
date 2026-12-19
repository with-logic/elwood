/** C-API-44. An unknown image count is distinct from an empty native composer. */
import { settledPtySnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import type { EmptyComposerObserver } from "../input/clear-ack.ts";
import { imageChipCount } from "./chip-wait.ts";

export function createVerifiedImageCountReader(
  terminal: ElwoodTerminal,
  emptyFrame: EmptyComposerObserver,
  workingEmptyFrame: EmptyComposerObserver,
  stagedDraft: () => string | undefined,
): () => number | undefined {
  let lastFrame: TerminalSnapshot | undefined;
  let count: number | undefined;
  return () => {
    // Recheck native eligibility on every poll, including when the last count was unknown.
    const frame = settledPtySnapshot(terminal);
    if (!frame) return undefined;
    if (frame !== lastFrame) {
      count = (emptyFrame() ?? workingEmptyFrame()) ? 0 : draftCount(stagedDraft());
      lastFrame = frame;
    }
    return count;
  };
}

function draftCount(draft: string | undefined): number | undefined {
  if (draft === undefined) return undefined;
  // Only the adapter's prompt row counts, including when the caret itself has wrapped.
  const end = draft.indexOf("\n");
  return imageChipCount(end === -1 ? draft : draft.slice(0, end));
}

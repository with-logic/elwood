/** C-API-44. An unknown image count is distinct from an empty native composer. */
import { settledPtySnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { EmptyComposerObserver } from "../input/clear-ack.ts";
import { imageChipCount } from "./chip-wait.ts";

export function verifiedImageCount(
  terminal: ElwoodTerminal,
  emptyFrame: EmptyComposerObserver,
  workingEmptyFrame: EmptyComposerObserver,
  stagedDraft: () => string | undefined,
): number | undefined {
  if (!settledPtySnapshot(terminal)) return undefined;
  if (emptyFrame() ?? workingEmptyFrame()) return 0;
  const draft = stagedDraft();
  if (draft === undefined) return undefined;
  // Only the adapter's prompt row counts, including when the caret itself has wrapped.
  const end = draft.indexOf("\n");
  return imageChipCount(end === -1 ? draft : draft.slice(0, end));
}

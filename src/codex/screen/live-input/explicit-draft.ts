/** Own-draft proof from a completed native working-composer paint (PRD §5.7). */
import type { ExplicitDraftPaint } from "../../../core/input/paste-guard.ts";
import type { FrameFactReader } from "../../../core/screen-facts.ts";
import {
  captureNativePaintGeneration,
  ptyDrawnCols,
  settledPtySnapshot,
} from "../../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../../terminal/headless.ts";
import { matchesRenderedDraft } from "./multiline.ts";

/** Codex counts Unicode scalar values with CRLF folded to one newline. */
export function pastedContentMarker(payload: string): string {
  let length = 0;
  let previousCr = false;
  for (const char of payload) {
    if (!(previousCr && char === "\n")) length++;
    previousCr = char === "\r";
  }
  return length > 1_000 ? `[Pasted Content ${length} chars]` : "";
}

const pasteLabel = /^\[Pasted Content \d+ chars\]$/;
export const isPasteLabel = (payload: string): boolean => pasteLabel.test(payload.trimEnd());

/** Literal chip labels can look identical to native collapsed paste summaries. */
export function renderedPasteMarker(payload: string): string | undefined {
  const literal = payload.trimEnd();
  return pasteLabel.test(literal)
    ? literal
    : (payload.length > 1_000 && pastedContentMarker(payload)) || undefined;
}

export function prepareExplicitDraft(
  terminal: ElwoodTerminal,
  payload: string,
  readFacts: FrameFactReader,
  readDraft: () => string | undefined,
  empty: () => object | undefined,
):
  | (ExplicitDraftPaint & { readonly fresh: ReturnType<typeof captureNativePaintGeneration> })
  | undefined {
  const frame = settledPtySnapshot(terminal);
  if (!(frame && empty())) return undefined;
  if (!readFacts({ text: frame.text, title: terminal.title }).facts.working_visible)
    return undefined;
  const fresh = captureNativePaintGeneration(terminal);
  let marker: string | undefined;
  const matchesDraft = () => {
    if (fresh() === undefined) return false;
    const draft = readDraft();
    if (draft === undefined) return false;
    const text = draft.slice(2);
    if (payload.length > 1_000 && text.startsWith("[Pasted Content ")) {
      marker ??= pastedContentMarker(payload);
      if (text === marker) return true;
    }
    return matchesRenderedDraft(draft.split("\n"), payload, ptyDrawnCols(terminal));
  };
  let appeared = false;
  return {
    fresh,
    stillVisible: () => {
      const matches = matchesDraft();
      appeared ||= matches;
      return matches;
    },
    cleared: () => appeared && fresh() !== undefined && Boolean(empty()),
  };
}

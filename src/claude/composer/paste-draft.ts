/** Identify a pending Claude paste by literal text or the native pill from its first echo (C-API-56). */
import { createHash } from "node:crypto";
import type { NativeDraftReader } from "../../core/input/paste-guard.ts";
import { readScreenFacts } from "../../core/screen-facts.ts";
import {
  captureNativePaintGeneration,
  settledCursorVisible,
  settledPtySnapshot,
} from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { claudeScreenFactTable } from "../screen-table.ts";
import { claudeEmptyInputFrame } from "./empty-input.ts";
import { captureClaudeModalDismissal } from "./modal-escape.ts";

const pastePill = /^\[Pasted text #[1-9]\d* \+(\d+) lines?\]$/u;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export function captureClaudePasteDraft(
  terminal: ElwoodTerminal,
  payload: string,
  readStaged: (frame: NonNullable<ReturnType<typeof settledPtySnapshot>>) => string | undefined,
): NativeDraftReader {
  const freshPaint = captureNativePaintGeneration(terminal);
  const priorFrame = settledPtySnapshot(terminal);
  const beganEmpty = priorFrame !== undefined && claudeEmptyInputFrame(terminal) !== undefined;
  const priorDraft = priorFrame && readStaged(priorFrame);
  const priorDigest = priorDraft === undefined ? undefined : digest(priorDraft);
  const digestOfPaste = digest(payload);
  const pasteLength = payload.length;
  let lineBreaks = 0;
  for (let index = 0; index < payload.length; index += 1)
    if (payload[index] === "\n") lineBreaks += 1;
  let pill: string | undefined;
  let sawDraft = false;
  const identifyDraft = (draft: string, bindPill: boolean) => {
    const fingerprint = digest(draft);
    if (fingerprint === priorDigest) return "changed";
    const sameText = draft.length === pasteLength && fingerprint === digestOfPaste;
    const opaque = pastePill.exec(draft);
    const firstEchoCanBindPill =
      bindPill && !sawDraft && beganEmpty && opaque?.[1] === String(lineBreaks);
    sawDraft = true;
    if (firstEchoCanBindPill) pill = draft;
    return sameText || draft === pill ? "same" : "changed";
  };
  return {
    observe(bindPill) {
      const frame = settledPtySnapshot(terminal);
      if (!frame) return { blocked: false, draft: "unknown" };
      const { facts } = readScreenFacts(claudeScreenFactTable, {
        text: frame.text,
        title: terminal.title,
      });
      if (facts.blocking_prompt_visible) return { blocked: true, draft: "unknown" };
      if (freshPaint() === undefined) return { blocked: false, draft: "unknown" };
      const draft = settledCursorVisible(terminal.xterm) ? readStaged(frame) : undefined;
      if (draft === undefined) {
        return {
          blocked: false,
          draft: claudeEmptyInputFrame(terminal) ? "empty" : "unknown",
        };
      }
      return { blocked: false, draft: identifyDraft(draft, bindPill) };
    },
    captureDismissal: (input) => captureClaudeModalDismissal(terminal, input),
  };
}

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
import { captureClaudeModalEscapeRepaint } from "./modal-escape.ts";

const imageChips = /^\[Image #\d+\](?: *\[Image #\d+\])*$/u;
const pastePill = /^\[Pasted text #[1-9]\d* \+(\d+) lines?\]$/u;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export function captureClaudePasteDraft(
  terminal: ElwoodTerminal,
  payload: string,
  hasOwnedStagedImages: boolean,
  readStaged: (frame: NonNullable<ReturnType<typeof settledPtySnapshot>>) => string | undefined,
): NativeDraftReader {
  const freshPaint = captureNativePaintGeneration(terminal);
  const priorFrame = settledPtySnapshot(terminal);
  const beganEmpty = priorFrame !== undefined && claudeEmptyInputFrame(terminal) !== undefined;
  const priorDraft = priorFrame && readStaged(priorFrame);
  const ownedChips =
    hasOwnedStagedImages && priorDraft && imageChips.test(priorDraft) ? priorDraft : undefined;
  const beganWithOwnedInput = beganEmpty || ownedChips !== undefined;
  const whitespaceOnly = payload.trim().length === 0;
  const priorDigest = priorDraft === undefined ? undefined : digest(priorDraft);
  let unhashedPayload = payload;
  let digestOfPaste: string | undefined;
  const discardPayload = () => {
    unhashedPayload = "";
  };
  const pasteLength = payload.length;
  // Claude labels a four-line paste +3 lines because it counts newline separators.
  let lineBreaks = 0;
  for (let index = 0; index < payload.length; index += 1)
    if (payload[index] === "\n") lineBreaks += 1;
  let pill: string | undefined;
  let sawDraft = false;
  const matchesLiteral = (text: string, fingerprint: string): boolean => {
    if (text.length !== pasteLength) return false;
    digestOfPaste ??= digest(unhashedPayload);
    discardPayload();
    return fingerprint === digestOfPaste;
  };
  const identifyDraft = (draft: string, allowInitialPillBinding: boolean) => {
    if (ownedChips && draft === ownedChips) return whitespaceOnly ? "same" : "changed";
    if (ownedChips && !draft.startsWith(`${ownedChips} `)) return "changed";
    const text = ownedChips ? draft.slice(ownedChips.length + 1) : draft;
    const fingerprint = digest(text);
    if (fingerprint === priorDigest) return "changed";
    const sameText = matchesLiteral(text, fingerprint);
    const opaque = pastePill.exec(text);
    const firstEchoCanBindPill =
      allowInitialPillBinding &&
      !sawDraft &&
      beganWithOwnedInput &&
      opaque?.[1] === String(lineBreaks);
    sawDraft = true;
    if (firstEchoCanBindPill) pill = draft;
    return sameText || draft === pill ? "same" : "changed";
  };
  return {
    observe(allowInitialPillBinding) {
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
      return { blocked: false, draft: identifyDraft(draft, allowInitialPillBinding) };
    },
    discardPayload,
    captureDismissal: (input) => captureClaudeModalEscapeRepaint(terminal, input),
  };
}

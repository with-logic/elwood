/** A live Codex 0.175.0 composer and draft rendered through the fake PTY. */
import { vi } from "vitest";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

const size = { cols: 100, rows: 40 };
const working = capturedFrame("codex-0.175.0/composer/working-guidance").trimEnd().split("\n");
const cursorY = working.findLastIndex((row) => row.startsWith("› "));
const shortcuts = working.at(-1)!;
const draftHint = "  tab to queue message · esc to interrupt";
export function composer({
  draft,
  additionalFooterRow,
}: {
  draft?: string;
  additionalFooterRow?: string;
} = {}) {
  const hint = draft ? draftHint : shortcuts;
  const lines = [
    ...working.slice(0, -1),
    ...(additionalFooterRow ? [additionalFooterRow] : []),
    hint,
  ];
  if (draft) lines[cursorY] = `› ${draft}`;
  return nativeFrameOutput({
    text: lines.join("\n"),
    title: "⠋ Run shell probe | project",
    cursorX: draft ? draft.length + 2 : 2,
    cursorY,
    visible: true,
  });
}

export async function startWorkingSession() {
  const h = await start({ initialSize: size }, { version: "0.175.0" });
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  const anchor = h.session.sendPrompt("Run shell probe");
  await vi.advanceTimersByTimeAsync(150);
  await anchor;
  const written = h.writes().length;
  return { ...h, writes: () => h.writes().slice(written) };
}

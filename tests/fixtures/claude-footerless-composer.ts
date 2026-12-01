/** The Claude 2.1.332 composer after closing /model and resizing to 100×9 (PRD §5.4). */
import type { NativeFrame } from "./native-input-frame.ts";

export const rule = "─".repeat(100);
export const nativeRows = [
  " ▝▝   ▝▝   PRIVATE_PROJECT",
  "",
  "",
  "❯ /model",
  "  ⎿  Kept model as Opus 5.5 (default)",
  "  <account notice>",
  rule,
  "❯ ",
  rule,
];
export const capture = (
  rows: readonly string[],
  changes: Partial<NativeFrame> = {},
): NativeFrame => ({
  text: rows.join("\n"),
  cursorX: 2,
  cursorY: rows.length - 2,
  title: "✳ Claude Code",
  visible: true,
  ...changes,
});

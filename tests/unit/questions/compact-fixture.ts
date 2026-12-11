/** Captured single-choice compact panel and cursor readings (C-QUESTION-03). */
import { parseClaudeQuestionScreen } from "../../../src/claude/questions/screen.ts";
import { definitions, frame } from "./helpers.ts";
import { nativeQuestions } from "./lifecycle-helpers.ts";

// Dialog block from Claude 2.1.341 with the test's hook metadata, including the native indent.
export const text = [
  "─────────────────",
  "  Ask · Color",
  "",
  "  Which test color?",
  "  ❯ 1. Amber",
  "       Warm",
  "    2. Blue",
  "       Cool",
  "    3. Type something else",
  "",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
  "",
].join("\n");
export const single = definitions.slice(0, 1);
export const compactQuestions = nativeQuestions.slice(0, 1);
export const compactFrame = { ...frame(text), cursorRow: 4, cursorX: 2 };
export function read(screen: string, cursorX = 2, cursorRow = 4) {
  return parseClaudeQuestionScreen({ ...frame(screen), cursorX, cursorRow }, single);
}

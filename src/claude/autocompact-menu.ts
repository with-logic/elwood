/** Claude 2.1.353 asks the human to choose an autocompact setting (PRD §5.4). */
import { matchesFooter } from "../core/footer-text.ts";

const title = "Autocompact now defaults to 400k tokens";
const choices = ["Apply (all models)", "Apply (Fable 5.2 only)", "Keep 1M"];

export function isClaudeAutocompactMenu(text: string): boolean {
  const rows = text.split("\n");
  const start = rows.findLastIndex((row) => row.trim() === title);
  const footer = rows.findLastIndex((row) => row.trim());
  if (start < 0 || !matchesFooter(rows[footer], "enter to confirm · esc to close")) return false;
  const options = rows
    .slice(start + 1, footer)
    .map((row) => row.trim())
    .filter(Boolean)
    .slice(-3);
  return (
    options.filter((row) => row.startsWith("❯ ")).length === 1 &&
    choices.every((choice, index) => options[index]?.replace(/^❯\s+/, "") === choice)
  );
}

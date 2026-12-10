/** Native model-dialog closing hints shared by complete/prefix readers (C-API-24/55). */
export const claudeModelFooter = /\besc to cancel\b/i;
export const codexModelFooter = /\besc (?:to go )?back\b/i;

/**
 * Every clause of Claude's model-picker hint row, compared ignoring case (Claude 2.1.341 draws
 * the row in lower case and opens it with `↑/↓ to navigate`). Claude's own list, so a clause
 * Claude adds cannot widen Codex's footer, nor make Claude's question dialog
 * (`Enter to select · ↑/↓ to navigate · Esc to cancel`) read as its picker.
 */
export const claudeHintClauses: readonly string[] = [
  "↑/↓ to navigate",
  "←/→ to adjust",
  "s to use this session only",
  "enter to save",
  "enter to set as default",
  "enter to expand",
  "enter to collapse",
  "esc to cancel",
];
// Codex's clauses. It still accepts Claude's older ones, as it always has.
const codexHintClause =
  /^(?:esc (?:to cancel|(?:to go )?back)|enter (?:(?:to )?(?:confirm|save|select|expand|collapse)|to set as default|default)|s (?:to use this session only|session)|←\/→ to adjust|press enter to confirm or esc to go back)$/i;

const isClaudeClause = (clause: string) => claudeHintClauses.includes(clause.toLowerCase());
const isCodexClause = (clause: string) => codexHintClause.test(clause);

/**
 * A phrase inside prose cannot grant the closing hint's write authority. Claude's closing
 * clause (`esc to cancel`) selects Claude's clause list; any other footer reads as Codex's.
 */
export function isModelFooter(line: string, footer: RegExp): boolean {
  if (!footer.test(line)) return false;
  const isClause = claudeModelFooter.test(line) ? isClaudeClause : isCodexClause;
  return line.split(/[·•]/).every((clause) => isClause(clause.trim()));
}

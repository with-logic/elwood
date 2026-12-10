/**
 * Reads a model dialog's closing hint row (C-API-24/55). The clauses each CLI draws belong to
 * that CLI's adapter grammar, so one CLI's new clause cannot widen what counts as the other's.
 */
import type { DialogGrammar } from "./dialog-region.ts";

/**
 * A phrase inside prose cannot grant the closing hint's write authority: the row must carry the
 * grammar's closing hint, and every clause between its `·` separators must be the CLI's own.
 */
export function isModelFooter(
  line: string,
  grammar: Pick<DialogGrammar, "footer" | "isFooterClause">,
): boolean {
  if (!grammar.footer.test(line)) return false;
  return line.split(/[·•]/).every((clause) => grammar.isFooterClause(clause.trim()));
}

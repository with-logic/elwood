/**
 * The shape of a captured Codex footer, shared by every version's captures in this
 * directory (C-CODEX-26).
 */
export type CapturedFooter = {
  readonly shape: string;
  /** The terminal's width when Codex drew the rows. */
  readonly cols: number;
  /** Whether Codex wrapped the status footer onto continuation rows. */
  readonly wrapped: boolean;
  readonly rows: readonly string[];
};

/** Content-free lifecycle diagnostic for bounded Claude native turn ownership (PRD §5.3, §5.7). */
export type ClaudeTurnHistoryFullWarning = {
  readonly elwoodSessionId: string;
  readonly agent: "claude";
  readonly source: "lifecycle";
  readonly code: "claude_turn_history_full";
  readonly severity: "warning";
  readonly message: "Claude turn history is full. New turns rely on the terminal display or caller submission.";
  readonly raw: "";
};

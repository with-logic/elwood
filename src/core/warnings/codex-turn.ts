/** Content-free diagnostics from Codex turn observation (PRD §5.3, §7A.3, C-CODEX-30). */
type TurnWarning<Code extends string> = {
  readonly elwoodSessionId: string;
  readonly agent: "codex";
  readonly source: "lifecycle";
  readonly code: Code;
  readonly severity: "warning";
  readonly message: string;
  readonly raw: Code;
};

export type CodexTurnWarning =
  | TurnWarning<"prompt_start_unconfirmed">
  | TurnWarning<"codex_turn_observer_failed">;

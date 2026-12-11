/** Codex has not acknowledged a submitted prompt within five seconds (§5.7). */
export type PromptStartUnconfirmedWarning = {
  readonly elwoodSessionId: string;
  readonly agent: "codex";
  readonly source: "lifecycle";
  readonly code: "prompt_start_unconfirmed";
  readonly severity: "warning";
  readonly message: string;
  readonly raw: "prompt_start_unconfirmed";
};

/** A Codex prompt received no turn confirmation after its physical Enter (PRD §5.3, C-CODEX-30). */
export type InputNotDeliveredWarning = {
  readonly elwoodSessionId: string;
  readonly agent: "codex";
  readonly source: "lifecycle";
  readonly code: "input_not_delivered";
  readonly severity: "warning";
  readonly message: string;
  readonly raw: "input_not_delivered";
};

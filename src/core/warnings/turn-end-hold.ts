/**
 * Content-free diagnostics for a turn end that waited out its limit (PRD §5.3, §5.7):
 * Claude's turn-end hold released input a busy or unrecognized screen still held (C-ATTN-10),
 * or a Codex turn ended from the screen because its rollout recorded no end (C-TURN-02).
 */
export type TurnEndHoldExpiredWarning = {
  readonly elwoodSessionId: string;
  readonly agent: "claude";
  readonly source: "terminal";
  readonly code: "turn_end_hold_expired";
  readonly severity: "warning";
  readonly message: "Queued input was released at the turn-end hold's limit, without a stable composer frame.";
  readonly raw: "turn_end_hold_expired";
};

export function turnEndHoldExpiredWarning(elwoodSessionId: string): TurnEndHoldExpiredWarning {
  return Object.freeze({
    elwoodSessionId,
    agent: "claude",
    source: "terminal",
    code: "turn_end_hold_expired",
    severity: "warning",
    message:
      "Queued input was released at the turn-end hold's limit, without a stable composer frame.",
    raw: "turn_end_hold_expired",
  });
}

export type TurnEndUnrecordedWarning = {
  readonly elwoodSessionId: string;
  readonly agent: "codex";
  readonly source: "terminal";
  readonly code: "turn_end_unrecorded";
  readonly severity: "warning";
  readonly message: "Codex did not record this turn's end within 5 seconds. Elwood ended the turn from the screen.";
  readonly raw: "turn_end_unrecorded";
};

export function turnEndUnrecordedWarning(elwoodSessionId: string): TurnEndUnrecordedWarning {
  return {
    elwoodSessionId,
    agent: "codex",
    source: "terminal",
    code: "turn_end_unrecorded",
    severity: "warning",
    message:
      "Codex did not record this turn's end within 5 seconds. Elwood ended the turn from the screen.",
    raw: "turn_end_unrecorded",
  };
}

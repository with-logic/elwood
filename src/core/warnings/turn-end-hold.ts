/**
 * Content-free diagnostics for a turn end that waited out its limit (PRD §5.3, §5.7):
 * Claude's turn-end hold released input a busy or unrecognized screen still held (C-ATTN-10),
 * or a turn ended from the screen because its native end could not be confirmed (C-TURN-02).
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

/** How long a finished screen waits for the turn's own end record (C-TURN-02). */
export const turnEndRecordLimitSeconds = 5;

const unconfirmed = "Elwood could not confirm this turn's end from";
const endedBy =
  `within ${turnEndRecordLimitSeconds} seconds, so it ended the turn from the screen.` as const;
/** One pair for each adapter, so that narrowing the warning by `agent` narrows its message. */
const unrecordedEnds = {
  claude: { agent: "claude", message: `${unconfirmed} Claude's transcript ${endedBy}` },
  codex: { agent: "codex", message: `${unconfirmed} Codex's rollout ${endedBy}` },
} as const;

export function turnEndUnrecordedWarning(
  agent: keyof typeof unrecordedEnds,
  elwoodSessionId: string,
) {
  return Object.freeze({
    elwoodSessionId,
    ...unrecordedEnds[agent],
    source: "terminal",
    code: "turn_end_unrecorded",
    severity: "warning",
    raw: "turn_end_unrecorded",
  } as const);
}

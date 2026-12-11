/**
 * Single source of truth for session-status literals and their categories.
 * `ElwoodSessionStatus` is derived from these tuples, and the live/terminal
 * category sets are built from the same source — so adding a status is one edit
 * and cannot silently desync the type or lifecycle guards. Status is live-only and
 * is never persisted (§8.2).
 * Implements PRD §5 lifecycle guarantees.
 */

/** Statuses of a started, not-yet-terminated interactive session. */
export const liveStatusList = ["running", "ready", "blocked"] as const;
/** Statuses a session cannot leave under normal work (teardown may supersede). */
export const terminalStatusList = ["exited", "stopped", "killed", "torn_down"] as const;
/** The pre-live bootstrap status, before startup health has produced a live one. */
export const startingStatus = "starting" as const;

export const allStatusList = [startingStatus, ...liveStatusList, ...terminalStatusList] as const;

export type ElwoodSessionStatus = (typeof allStatusList)[number];

/** Statuses a session cannot leave under normal work; teardown may still supersede. */
export const terminalStatuses: ReadonlySet<ElwoodSessionStatus> = new Set(terminalStatusList);
/** Statuses of a started, not-yet-terminated interactive session. */
export const liveStatuses: ReadonlySet<ElwoodSessionStatus> = new Set(liveStatusList);

/** The kinds of evidence that can drive a session status transition. */
export type ElwoodStatusEvidence =
  | "startup_usable"
  | "initial_ready"
  | "hook_turn_ended"
  | "rollout_turn_started"
  | "rollout_turn_ended"
  | "rendered_turn_started"
  | "rendered_turn_ended"
  | "caller_submitted"
  | "blocking_prompt_shown"
  | "blocking_prompt_cleared"
  | "terminal_exited"
  | "stop_completed"
  | "kill_completed"
  | "teardown_completed";

/** One live-only status-decision log entry; `to` is undefined when ignored. */
export type ElwoodStatusDecision = {
  readonly evidence: ElwoodStatusEvidence;
  readonly from: ElwoodSessionStatus;
  readonly to: ElwoodSessionStatus | undefined;
  readonly reason: string;
};
